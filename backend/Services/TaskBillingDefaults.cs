using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;

namespace PayPlanner.Api.Services;

// Apply event rules only to new hearings, new final reports or a transition to cancelled.
internal static class TaskBillingDefaults
{
    internal const string CourtHearingKey = "tasks.courtHearingBillingClassification";
    internal const string CourtAttendanceKey = "tasks.courtAttendanceBillingClassification";
    internal const string CaseFinalReportKey = "tasks.caseFinalReportBillingClassification";
    internal const string CancelledKey = "tasks.cancelledTaskBillingClassification";

    internal static bool IsValidSetting(string? value)
        => value is null or TaskClientBillingClassification.Internal or TaskClientBillingClassification.Billable;

    internal static string Read(string? value)
        => value == TaskClientBillingClassification.Billable ? value : TaskClientBillingClassification.Internal;

    internal static bool HasRule(TaskJournalItem task)
        => task.ClientCaseId is > 0 && (task.ClientId is > 0 || task.LegalEntityId is > 0)
            && (task.Status == "cancelled" || task.Type == "courtHearing");

    internal static bool IsUndecidedWithoutLinks(TaskJournalItem task)
        => task.ClientBillingClassification == TaskClientBillingClassification.Legacy
            && task.BillingDecisionAt is null && task.BillingContractId is null
            && task.BillingInvoiceId is null && task.BillingModeSnapshot is null
            && !task.ContractorPaymentEnabled && task.ContractorPaymentId is null
            && task.ContractorPaymentAmount.GetValueOrDefault() == 0 && task.ContractorPaymentDueDate is null
            && !task.ContractorPaymentOnResult && task.ContractorPaymentResultDelayDays.GetValueOrDefault() == 0;

    internal static void Apply(TaskJournalItem task, TaskJournalSettingsDto settings, DateTime now)
    {
        if (HasRule(task) && IsUndecidedWithoutLinks(task))
            ApplyDecision(task, settings.CourtHearingBillingClassification, settings.CancelledTaskBillingClassification, now);
    }

    internal static async Task ApplyAsync(PaymentContext db, IEnumerable<TaskJournalItem> events, DateTime now,
        CancellationToken ct, IReadOnlySet<TaskJournalItem>? newAttendance = null)
    {
        var candidates = events.Where(HasRule).Where(IsUndecidedWithoutLinks).Distinct().ToArray();
        if (candidates.Length == 0) return;
        var rules = await db.SystemSettings.AsNoTracking()
            .Where(s => s.Key == CourtHearingKey || s.Key == CourtAttendanceKey || s.Key == CancelledKey)
            .ToDictionaryAsync(s => s.Key, s => s.Value, ct);
        foreach (var task in candidates)
        {
            // Only the synchronizer can identify a newly generated attendance task. User-editable tags are not authority.
            var hearingRule = newAttendance?.Contains(task) == true ? CourtAttendanceKey : CourtHearingKey;
            ApplyDecision(task, rules.GetValueOrDefault(hearingRule), rules.GetValueOrDefault(CancelledKey), now, hearingRule);
        }
    }

    private static void ApplyDecision(TaskJournalItem task, string? hearing, string? cancelled, DateTime now, string hearingRule = CourtHearingKey)
    {
        var isCancelled = task.Status == "cancelled";
        // A court control reminder never becomes a chargeable service on cancellation.
        var control = ClientCaseDeadlineTaskSyncService.IsUnclassifiedControlReminder(task);
        var classification = control ? TaskClientBillingClassification.Internal : Read(isCancelled ? cancelled : hearing);
        var reason = control ? "контрольный срок" : isCancelled ? "отмена задачи" : "судебное заседание";
        RecordDecision(task, classification, control ? "control" : isCancelled ? CancelledKey : hearingRule, reason, now);
    }

    internal static void ApplyNewFinalReport(TaskJournalItem task, string? rule, DateTime now)
    {
        if (task.Id != 0 || !task.IsCaseFinalReport || !IsUndecidedWithoutLinks(task)) return;
        var classification = task.ClientId is > 0 || task.LegalEntityId is > 0
            ? Read(rule)
            : TaskClientBillingClassification.Internal;
        RecordDecision(task, classification, CaseFinalReportKey, "итоговый отчёт по делу", now);
    }

    private static void RecordDecision(TaskJournalItem task, string classification, string rule, string reason, DateTime now)
    {
        task.ClientBillingClassification = classification;
        task.BillingDecisionAt = now;
        var billable = classification == TaskClientBillingClassification.Billable;
        task.Comments.Add(new TaskJournalComment
        {
            Kind = "system",
            AuthorName = "Система",
            Text = $"Учёт задачи выбран автоматически ({reason}): {(billable ? "платная без счёта" : "неоплачиваемая")}.",
            MetadataJson = JsonSerializer.Serialize(new
            {
                kind = "billingDefault",
                previousStatus = "legacy",
                nextStatus = billable ? "unbilled" : "internal",
                rule,
            }),
            CreatedAt = now,
        });
    }
}
