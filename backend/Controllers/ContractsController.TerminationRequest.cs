using System.Globalization;
using System.Net.Mail;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;

namespace PayPlanner.Api.Controllers;

public partial class ContractsController
{
    private const string ReceivedTerminationConfirmation = "Письменное подтверждение клиента приложено к расторжению.";
    private static readonly TimeSpan ConfirmationDeliveryTimeout = TimeSpan.FromSeconds(30);

    private sealed record ConfirmationRecipient(int CaseId, int? ClientId, int? LegalEntityId, string CaseTitle, string Email);
    private sealed record ConfirmationLetter(int CaseId, string Recipient, string Subject, string Body);

    private async Task<ConfirmationRecipient?> ResolveConfirmationRecipientAsync(int contractId, int caseId, CancellationToken ct)
    {
        var access = await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Cases, ct, requireApprovedUser: true);
        if (access?.Permission is not { CanView: true, CanEdit: true }) return null;
        var candidate = await EligibleTerminationCases(contractId, access.Visibility).Where(item => item.Id == caseId
            && ((item.ClientId.HasValue && _db.ClientContracts.Any(link => link.ContractId == contractId && link.ClientId == item.ClientId))
                || (item.LegalEntityId.HasValue && _db.LegalEntityContracts.Any(link => link.ContractId == contractId && link.LegalEntityId == item.LegalEntityId))))
            .Select(item => new
            {
                item.Id,
                item.Title,
                item.ClientId,
                item.LegalEntityId,
                Email = item.Client != null ? item.Client.Email : item.LegalEntity != null ? item.LegalEntity.Email : null,
            }).SingleOrDefaultAsync(ct);
        if (candidate is null || !MailAddress.TryCreate(candidate.Email?.Trim(), out var recipient)) return null;
        return new ConfirmationRecipient(candidate.Id, candidate.ClientId, candidate.LegalEntityId, candidate.Title, recipient.Address);
    }

    private static ConfirmationLetter BuildConfirmationLetter(ConfirmationRecipient recipient, string number, DateTime date)
    {
        var dateText = date.ToString("dd.MM.yyyy", CultureInfo.InvariantCulture);
        return new ConfirmationLetter(recipient.CaseId, recipient.Email, $"Подтверждение расторжения договора № {number}",
            $"""
            Здравствуйте!

            Просим письменно подтвердить дату расторжения договора № {number}: {dateText}.
            В ответе укажите, есть ли у вас замечания к объёму оказанных услуг, и подтвердите порядок окончательных расчётов или напишите ваши предложения.

            Ответьте на это письмо или приложите подписанное соглашение в ответном письме.
            """);
    }

    private IDataProtector ConfirmationPreviewProtector() => TerminationActorProtector().CreateProtector("termination-request-email.v1");

    private static string ConfirmationLetterFingerprint(int contractId, ConfirmationLetter letter)
        => Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(new { contractId, letter })));

    private bool MatchesConfirmationPreview(int contractId, ConfirmationLetter letter, string version)
    {
        if (string.IsNullOrWhiteSpace(version) || version.Length > 1024) return false;
        try
        {
            return string.Equals(ConfirmationPreviewProtector().Unprotect(version),
                ConfirmationLetterFingerprint(contractId, letter), StringComparison.Ordinal);
        }
        catch (CryptographicException) { return false; }
    }

    private async Task<DateTime> CalculateConfirmationDueAsync(DateTime now, int actorId, CancellationToken ct)
    {
        var zone = await CalendarTimeZoneHelper.ResolveUserTimeZoneAsync(_db, actorId, ct);
        var localStart = CalendarTimeZoneHelper.ToUserLocal(now, zone);
        var calendar = await ReadConfirmationCalendarAsync(ct);
        var date = ProceduralDeadlineCalculator.Calculate(new ProceduralDeadlineCalculationRequest
        {
            StartAt = localStart,
            Rule = "workingDays",
            DaysToAdd = 3,
            WorkingDates = calendar.WorkingDates,
            AdditionalNonWorkingDates = calendar.NonWorkingDates,
        }).DeadlineAt!.Value;
        return CalendarTimeZoneHelper.FromUserLocalToUtc(date.Date.Add(localStart.TimeOfDay), zone);
    }

    private async Task<(List<DateTime> WorkingDates, List<DateTime> NonWorkingDates)> ReadConfirmationCalendarAsync(CancellationToken ct)
    {
        var raw = await _db.SystemSettings.AsNoTracking().Where(item => item.Key == "cases.productionCalendar")
            .Select(item => item.Value).SingleOrDefaultAsync(ct);
        if (string.IsNullOrWhiteSpace(raw)) return ([], []);
        try
        {
            using var document = JsonDocument.Parse(raw);
            return (ReadDates("workingDates"), ReadDates("nonWorkingDates"));

            List<DateTime> ReadDates(string name)
                => document.RootElement.ValueKind == JsonValueKind.Object
                    && document.RootElement.TryGetProperty(name, out var array) && array.ValueKind == JsonValueKind.Array
                    ? array.EnumerateArray()
                        .Where(value => value.ValueKind == JsonValueKind.Object)
                        .Select(value => value.TryGetProperty("date", out var date) && date.ValueKind == JsonValueKind.String
                            && DateTime.TryParseExact(date.GetString(), "yyyy-MM-dd", CultureInfo.InvariantCulture,
                                DateTimeStyles.None, out var result) ? (DateTime?)result : null)
                        .OfType<DateTime>().ToList()
                    : [];
        }
        catch (JsonException) { return ([], []); }
    }

    private TaskJournalItem MakeTerminationConfirmationTask(Contract contract, ConfirmationRecipient recipient, int actorId,
        DateTime now, DateTime dueAt)
    {
        var label = $"{contract.Number} · {recipient.CaseTitle}";
        var actorName = User.GetDisplayName();
        return new TaskJournalItem
        {
            ClientCaseId = recipient.CaseId,
            ClientId = recipient.ClientId,
            LegalEntityId = recipient.LegalEntityId,
            ClientBillingClassification = TaskClientBillingClassification.Internal,
            BillingDecisionAt = now,
            ObjectName = label[..Math.Min(label.Length, 300)],
            Title = "Получить письменное подтверждение расторжения",
            Description = "Проверьте ответ клиента на письмо о расторжении. Приложите письмо клиента или подписанное соглашение в черновик расторжения.",
            AssigneeUserId = actorId,
            AssigneeName = actorName,
            AuthorUserId = actorId,
            AuthorName = actorName,
            DueAt = dueAt,
            Type = "control",
            ChannelsJson = """["inApp"]""",
            CreatedAt = now,
            UpdatedAt = now,
        };
    }

    private static ContractTerminationConfirmationRequestDto MapConfirmationRequest(ContractTerminationConfirmationRequest request, bool hasProof)
    {
        var state = request.DeliveryState;
        if (state == ContractTerminationConfirmationRequest.Sending
            && DateTime.UtcNow > request.RequestedAtUtc.Add(ConfirmationDeliveryTimeout))
            state = ContractTerminationConfirmationRequest.Uncertain;
        return new ContractTerminationConfirmationRequestDto(request.Id, state,
            ContractDomainService.NormalizeUtcInstant(request.RequestedAtUtc),
            ContractDomainService.NormalizeUtcInstant(request.ReplyDueAtUtc), request.TaskId,
            !hasProof && state != ContractTerminationConfirmationRequest.Unavailable);
    }

    private async Task<ContractTerminationConfirmationRequestDto?> ReadConfirmationRequestAsync(
        ContractTerminationProcess draft, CancellationToken ct)
    {
        var latest = await _db.ContractTerminationConfirmationRequests.AsNoTracking().Where(item => item.ProcessId == draft.Id)
            .OrderByDescending(item => item.RequestedAtUtc).ThenByDescending(item => item.Id).FirstOrDefaultAsync(ct);
        return latest is null ? null : MapConfirmationRequest(latest, draft.ConfirmationDocumentId.HasValue);
    }

    private async Task SyncTerminationConfirmationTaskAsync(ContractTerminationProcess draft, DateTime now, CancellationToken ct)
    {
        var request = await _db.ContractTerminationConfirmationRequests.Include(item => item.Task)
            .SingleOrDefaultAsync(item => item.ProcessId == draft.Id
                && item.DeliveryState != ContractTerminationConfirmationRequest.Unavailable, ct);
        if (request?.Task is not { } task) return;
        if (draft.ConfirmationDocumentId.HasValue && task.Status is not ("done" or "cancelled"))
        {
            task.Status = "done";
            task.Result = ReceivedTerminationConfirmation;
        }
        else if (!draft.ConfirmationDocumentId.HasValue && task.Status == "done" && task.Result == ReceivedTerminationConfirmation)
        {
            task.Status = "new";
            task.Result = null;
        }
        else return;

        task.StatusTransitionToken = Guid.NewGuid().ToString("N");
        task.UpdatedAt = now;
    }
}
