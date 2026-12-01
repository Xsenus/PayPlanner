using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using NpgsqlTypes;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Companies;
using PayPlanner.Api.Services.Invoices;
using Xunit;

namespace PayPlanner.Api.Tests;

internal sealed class TerminationEvidenceTestData : ICaseDocumentStorage
{
    internal static readonly ICaseDocumentStorage Storage = new TerminationEvidenceTestData();

    internal static Task<int> InsertLegacyProcessAsync(PaymentContext db, ContractTerminationProcess draft)
        => db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO "ContractTerminationProcesses" ("Id", "ContractId", "Version", "Step", "Terms",
                "TerminationDate", "SourceSnapshotJson", "CreatedAtUtc", "UpdatedAtUtc", "CompletedAtUtc",
                "ConfirmationDocumentId", "ConfirmationDocumentVersion", "ConfirmationCaseId")
            VALUES ({draft.Id}, {draft.ContractId}, {draft.Version}, {draft.Step}, {draft.Terms},
                {(draft.TerminationDate.HasValue ? DateOnly.FromDateTime(draft.TerminationDate.Value) : (DateOnly?)null)},
                {draft.SourceSnapshotJson}, {LegacyUtcTimestamp(db, draft.CreatedAtUtc)}, {LegacyUtcTimestamp(db, draft.UpdatedAtUtc)},
                {LegacyUtcTimestamp(db, draft.CompletedAtUtc)},
                {draft.ConfirmationDocumentId}, {draft.ConfirmationDocumentVersion}, {draft.ConfirmationCaseId})
            """);

    internal static object? LegacyUtcTimestamp(PaymentContext db, DateTime? value)
        => db.Database.IsNpgsql()
            ? new NpgsqlParameter
            {
                NpgsqlDbType = NpgsqlDbType.Timestamp,
                Value = value is DateTime timestamp ? DateTime.SpecifyKind(timestamp, DateTimeKind.Unspecified) : DBNull.Value,
            }
            : value;

    internal static async Task EnableCaseAccessAsync(PaymentContext db, int actorId)
    {
        var actor = await db.Users.Include(user => user.Role).ThenInclude(role => role!.Permissions)
            .SingleOrDefaultAsync(user => user.Id == actorId);
        if (actor is null)
        {
            var admin = await db.Roles.FirstOrDefaultAsync(role => role.Name == "admin")
                ?? new Role { Name = "admin", Description = "Synthetic admin" };
            db.Users.Add(new User
            {
                Id = actorId,
                Role = admin,
                FullName = "Synthetic actor",
                Email = $"termination-{actorId}@example.test",
                PasswordHash = "test",
                IsActive = true,
                IsApproved = true,
            });
        }
        else if (actor.Role is { Name: not "admin" } role)
        {
            var cases = role.Permissions.SingleOrDefault(permission => permission.Section == RolePermissionCatalog.Cases);
            if (cases is null)
            {
                cases = new RolePermission { Section = RolePermissionCatalog.Cases };
                role.Permissions.Add(cases);
            }
            cases.CanView = true;
            cases.CanEdit = true;
            cases.ViewScope = DataVisibilityScope.All;
        }
        await db.SaveChangesAsync();
    }

    internal static async Task<ClientCaseDocument> AddDocumentAsync(PaymentContext db, int contractId, bool available = true)
    {
        var document = new ClientCaseDocument
        {
            ClientCase = new ClientCase
            {
                Title = "Synthetic termination case",
                Client = new Client { Name = "Synthetic case owner", IsActive = true },
                ClientCaseContracts = { new ClientCaseContract { ContractId = contractId } },
            },
            DocumentType = "Письменное подтверждение расторжения",
            Status = "Получен",
            OriginalFileName = "confirmation.pdf",
            StoredFileName = "confirmation.pdf",
            StoragePath = available ? "synthetic/present.pdf" : "synthetic/missing.pdf",
            DocumentKey = $"manual:{Guid.NewGuid():N}",
            ContentType = "application/pdf",
            Version = 2,
            SizeBytes = 100,
        };
        db.Add(document);
        await db.SaveChangesAsync();
        return document;
    }

    internal static async Task PrepareSignedTerminationActAsync(
        PaymentContext db, ContractsController controller, int contractId, TerminateContractRequest request, bool sign = true)
    {
        var contract = await db.Contracts.AsNoTracking().Include(item => item.ClientContracts).Include(item => item.LegalEntityContracts)
            .SingleAsync(item => item.Id == contractId);
        var clientId = contract.ClientContracts.SingleOrDefault()?.ClientId;
        var entityId = contract.LegalEntityContracts.SingleOrDefault()?.LegalEntityId;
        Assert.True(clientId.HasValue ^ entityId.HasValue);
        var own = await OwnCompanyRegistry.LoadIdsAsync(db, default);
        var companyId = contract.SellerCompanyId ?? own.SingleOrDefault();
        if (companyId == 0)
        {
            var company = new LegalEntity { ShortName = "Synthetic closing company" };
            db.Add(company);
            await db.SaveChangesAsync();
            companyId = company.Id;
            db.Add(new SystemSetting { Key = "legalEntities.mainCompanyId", Value = FormattableString.Invariant($"{companyId}") });
            await db.SaveChangesAsync();
        }

        var actorId = int.Parse(controller.User.FindFirst(System.Security.Claims.ClaimTypes.NameIdentifier)!.Value,
            System.Globalization.CultureInfo.InvariantCulture);
        var actor = await db.Users.Include(item => item.Role).ThenInclude(role => role!.Permissions).SingleAsync(item => item.Id == actorId);
        if (actor.Role is { Name: not "admin" } role)
        {
            foreach (var section in new[] { RolePermissionCatalog.Accounts, RolePermissionCatalog.Acts, RolePermissionCatalog.Payments,
                         RolePermissionCatalog.Clients, RolePermissionCatalog.LegalEntities })
            {
                var permission = role.Permissions.SingleOrDefault(item => item.Section == section);
                if (permission is null)
                {
                    permission = new RolePermission { Section = section };
                    role.Permissions.Add(permission);
                }
                permission.CanView = true;
                permission.ViewScope = DataVisibilityScope.All;
                if (section == RolePermissionCatalog.Acts) permission.CanEdit = true;
            }
            actor.IsEmployee = true;
            if (!await db.UserCompanyAccesses.AnyAsync(item => item.UserId == actorId && item.LegalEntityId == companyId))
                db.Add(new UserCompanyAccess { UserId = actorId, LegalEntityId = companyId });
            await db.SaveChangesAsync();
        }

        var date = DateOnly.FromDateTime(request.TerminationDate);
        var draft = await db.ContractTerminationProcesses.AsNoTracking()
            .SingleOrDefaultAsync(item => item.ContractId == contractId && item.CompletedAtUtc == null);
        if (draft?.TerminationDate is not DateTime savedDate || DateOnly.FromDateTime(savedDate) != date)
        {
            var saved = Value(await controller.SaveTerminationDraft(contractId, new SaveContractTerminationDraftRequest
            {
                DraftId = draft?.Id,
                DraftVersion = draft?.Version,
                ReviewedVersion = request.ExpectedVersion,
                TerminationDate = request.TerminationDate,
                Reason = request.Reason,
                Terms = request.Terms,
                FinancialTerms = request.FinancialTerms,
                ConfirmationDocumentId = request.ConfirmationDocumentId,
            }, default));
            request.DraftId = saved.Id;
            request.DraftVersion = saved.Version;
        }
        else
        {
            request.DraftId = draft.Id;
            request.DraftVersion = draft.Version;
        }

        var calculated = Value(await controller.GetTerminationReconciliation(contractId, date, default));
        var version = Value(await controller.SaveTerminationReconciliationVersion(contractId,
            new(request.DraftId!.Value, request.DraftVersion!.Value, date, calculated.ReviewVersion, true), new TestPdf(), default));
        request.ReconciliationVersionId = version.Id;
        if (!sign) return;
        var document = new ClientCaseDocument
        {
            ClientCase = new ClientCase
            {
                Title = "Synthetic signed reconciliation case",
                ClientId = clientId,
                LegalEntityId = entityId,
                ClientCaseContracts = { new ClientCaseContract { ContractId = contractId } },
            },
            OriginalFileName = "signed-reconciliation.pdf",
            StoredFileName = "signed-reconciliation.pdf",
            StoragePath = "synthetic/present.pdf",
            ContentType = "application/pdf",
            SizeBytes = 70,
            DocumentKey = $"manual:{Guid.NewGuid():N}",
            DocumentType = "Подписанный акт сверки",
            Status = "Получен",
            Version = 1,
        };
        db.Add(document);
        await db.SaveChangesAsync();
        Value(await controller.RecordTerminationReconciliationSignature(contractId, version.Id,
            new(request.DraftId.Value, request.DraftVersion.Value, document.ClientCaseId, document.Id, document.Version, true), default));
    }

    private static T Value<T>(ActionResult<T> result)
        => Assert.IsType<T>(Assert.IsType<OkObjectResult>(result.Result).Value);

    private sealed class TestPdf : IInvoiceDocumentPdfService
    {
        public Task<byte[]> RenderAsync(string html, CancellationToken ct = default)
            => Task.FromResult("%PDF-1.7 synthetic reconciliation"u8.ToArray());
    }

    public bool Exists(string storagePath) => storagePath == "synthetic/present.pdf";
    public string BuildRelativePath(int caseId, string storedFileName) => throw new NotSupportedException();
    public string ResolvePath(string storagePath) => throw new NotSupportedException();
    public Task SaveAsync(string storagePath, Stream content, CancellationToken cancellationToken) => throw new NotSupportedException();
    public Task SaveAsync(string storagePath, byte[] content, CancellationToken cancellationToken) => throw new NotSupportedException();
    public void DeleteIfExists(string storagePath) => throw new NotSupportedException();
}
