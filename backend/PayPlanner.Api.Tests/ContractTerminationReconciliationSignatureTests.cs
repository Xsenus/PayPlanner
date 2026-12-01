using System.Data.Common;
using System.Security.Claims;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Controllers.V2;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Clients;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class ContractTerminationReconciliationSignatureTests(PostgreSqlModelTemplate template) : IClassFixture<PostgreSqlModelTemplate>
{
    [Theory]
    [InlineData(false, false)]
    [InlineData(false, true)]
    [InlineData(true, false)]
    [InlineData(true, true)]
    public async Task PinsExactSignedDocumentToArchivedVersionAndProtectsIt(bool postgres, bool organization)
    {
        await using var fixture = await BankImportProvenanceModelTests.ModelDatabase.CreateFromModelTemplateAsync(postgres, template);
        var db = fixture.Db;
        const int actorId = 501;
        await TerminationEvidenceTestData.EnableCaseAccessAsync(db, actorId);
        var company = new LegalEntity { ShortName = "Фирма для сверки" };
        var client = new Client { Name = "Физическое лицо", IsActive = true };
        var entity = new LegalEntity { ShortName = "Контрагент-организация" };
        var otherClient = new Client { Name = "Другой клиент", IsActive = true };
        db.AddRange(company, client, entity, otherClient);
        await db.SaveChangesAsync();
        db.Add(new SystemSetting { Key = "legalEntities.mainCompanyId", Value = company.Id.ToString() });
        var from = new DateOnly(2026, 5, 1);
        var through = new DateOnly(2026, 5, 28);
        var contract = new Contract
        {
            Number = "ТЕСТ-ПОДПИСЬ-СВЕРКИ",
            Date = from.ToDateTime(TimeOnly.MinValue),
            Status = ContractStatus.Concluded,
            SellerCompanyId = company.Id,
        };
        if (organization) contract.LegalEntityContracts.Add(new() { LegalEntityId = entity.Id });
        else contract.ClientContracts.Add(new() { ClientId = client.Id });
        db.Add(contract);
        await db.SaveChangesAsync();

        var matching = new ClientCase { Title = "Дело по договору", ClientId = organization ? null : client.Id, LegalEntityId = organization ? entity.Id : null };
        var unrelated = new ClientCase { Title = "Другое дело этого контрагента", ClientId = matching.ClientId, LegalEntityId = matching.LegalEntityId };
        var wrongParty = new ClientCase { Title = "Дело другого контрагента", ClientId = otherClient.Id };
        matching.ClientCaseContracts.Add(new() { ContractId = contract.Id });
        wrongParty.ClientCaseContracts.Add(new() { ContractId = contract.Id });
        db.AddRange(matching, unrelated, wrongParty);
        await db.SaveChangesAsync();

        var right = File(matching, "signed.pdf", 3);
        var replacement = File(matching, "replacement.pdf", 4);
        var missing = File(matching, "missing.pdf", 2, path: "synthetic/missing.pdf");
        var badType = File(matching, "evidence.txt", 1, media: "text/plain");
        var unrelatedFile = File(unrelated, "unrelated.pdf", 2);
        var wrongPartyFile = File(wrongParty, "other-party.pdf", 2);
        db.AddRange(right, replacement, missing, badType, unrelatedFile, wrongPartyFile);
        var protocolFile = organization ? File(matching, "protocol.pdf", 2) : replacement;
        if (organization) db.Add(protocolFile);
        var draft = new ContractTerminationProcess
        {
            Id = Guid.NewGuid(),
            Version = Guid.NewGuid(),
            ContractId = contract.Id,
            TerminationDate = through.ToDateTime(TimeOnly.MinValue),
            CreatedAtUtc = DateTime.UnixEpoch,
            UpdatedAtUtc = DateTime.UnixEpoch,
        };
        var first = Archive(draft, 'A');
        var second = Archive(draft, 'B');
        db.AddRange(draft, first, second);
        await db.SaveChangesAsync();

        var controller = Controller(db, actorId);
        var eligible = Value(await controller.GetTerminationReconciliationSignatureCases(contract.Id, first.Id, draft.Id, null, default));
        Assert.Equal(matching.Id, Assert.Single(eligible.Items).Id);
        var selection = new RecordContractTerminationReconciliationSignature(draft.Id, draft.Version, matching.Id, right.Id, right.Version, true);
        Assert.IsType<NotFoundResult>((await Save(first.Id, selection with { DraftId = Guid.NewGuid() })).Result);
        Assert.IsType<ConflictObjectResult>((await Save(first.Id, selection with { DraftVersion = Guid.NewGuid() })).Result);
        Assert.IsType<BadRequestObjectResult>((await Save(first.Id, selection with { ConfirmedSigned = false })).Result);
        Assert.IsType<ConflictObjectResult>((await Save(first.Id, selection with { DocumentVersion = right.Version + 1 })).Result);
        foreach (var document in new[] { missing, badType, unrelatedFile, wrongPartyFile })
        {
            Assert.IsType<ConflictObjectResult>((await Save(first.Id, selection with
            {
                CaseId = document.ClientCaseId,
                DocumentId = document.Id,
                DocumentVersion = document.Version,
            })).Result);
        }
        Assert.Empty(await db.ContractTerminationReconciliationSignatures.AsNoTracking().ToArrayAsync());

        var acceptedAt = DateTime.UtcNow.AddDays(-12);
        db.ContractTerminationReconciliationEmails.Add(new ContractTerminationReconciliationEmail
        {
            VersionId = first.Id,
            State = ContractTerminationReconciliationEmail.Sent,
            AttemptId = Guid.NewGuid(),
            Recipient = "department@example.test",
            RequestedByUserId = actorId,
            RequestedAtUtc = acceptedAt,
            CheckedAtUtc = acceptedAt,
        });
        await db.SaveChangesAsync();
        Assert.True((await TerminationReconciliationSignatureTasks.SyncAsync(db, DateTime.UtcNow, null, default)).Changed);
        var signed = Value(await Save(first.Id, selection));
        var followUp = await db.ContractTerminationReconciliationEmails.AsNoTracking().Include(item => item.SignatureTask)
            .Include(item => item.EscalationTask).SingleAsync(item => item.VersionId == first.Id);
        Assert.Equal("done", followUp.SignatureTask?.Status);
        Assert.Equal("done", followUp.EscalationTask?.Status);
        Assert.False(await TerminationReconciliationSignatureTasks.Waiting(db).AnyAsync());
        Assert.Equal(signed, Value(await Save(first.Id, selection)));
        Assert.IsType<ConflictObjectResult>((await Save(first.Id, selection with { DocumentId = replacement.Id, DocumentVersion = replacement.Version })).Result);
        Assert.IsType<ConflictObjectResult>((await Save(second.Id, selection)).Result);
        Assert.Single(await db.ObjectAuditEvents.Where(item => item.Action == "TERMINATION_ACT_SIGNED").ToArrayAsync());

        var download = Value(await controller.GetTerminationReconciliationSignature(contract.Id, first.Id, draft.Id, default));
        Assert.Equal(right.Id, download.Id);
        Assert.Equal(right.Version, download.Version);
        Assert.Equal(matching.Id, download.CaseId);
        Assert.IsType<NotFoundResult>((await controller.GetTerminationReconciliationSignature(contract.Id, second.Id, draft.Id, default)).Result);
        var versions = Value(await controller.GetTerminationReconciliationVersions(contract.Id, draft.Id, default));
        var signedVersion = Assert.Single(versions.Items, item => item.Id == first.Id);
        Assert.Equal(signed.RecordedAtUtc, signedVersion.SignatureRecordedAtUtc);
        Assert.False(signedVersion.SignatureFollowUp?.Waiting);
        Assert.Null(Assert.Single(versions.Items, item => item.Id == second.Id).SignatureRecordedAtUtc);
        Assert.IsType<ConflictObjectResult>((await controller.GetTerminationReconciliationEmailPreview(contract.Id, first.Id, draft.Id, default)).Result);

        if (organization) await TerminationEvidenceTestData.EnableCaseAccessAsync(db, 502);
        var dispute = new RecordContractTerminationReconciliationDisputeProtocolRequest(draft.Id, draft.Version,
            Reference(replacement), Reference(protocolFile), "Клиент оспаривает начисление.", 1250.75m, true);
        Assert.IsType<BadRequestObjectResult>((await Protocol(second.Id, dispute with { DisputedAmount = -1m })).Result);
        Assert.IsType<ConflictObjectResult>((await Protocol(second.Id, dispute with { DraftVersion = Guid.NewGuid() })).Result);
        Assert.IsType<ConflictObjectResult>((await Protocol(second.Id, dispute with { Protocol = Reference(wrongPartyFile) })).Result);
        Assert.IsType<ConflictObjectResult>((await Protocol(first.Id, dispute)).Result);
        var disputed = Value(await Protocol(second.Id, dispute));
        Assert.Equal(1250.75m, disputed.DisputedAmount);
        Assert.NotNull(disputed.ProtocolRecordedAtUtc);
        Assert.Null(disputed.ResolvedAtUtc);
        Assert.Equal(organization, disputed.EscalatedAtUtc.HasValue);
        Assert.Equal(disputed, Value(await Protocol(second.Id, dispute)));
        Assert.IsType<ConflictObjectResult>((await Protocol(second.Id, dispute with { DisputedAmount = 1300m })).Result);
        Assert.IsType<ConflictObjectResult>((await Save(second.Id, selection with
        {
            DocumentId = replacement.Id,
            DocumentVersion = replacement.Version,
        })).Result);
        Assert.IsType<NotFoundResult>((await controller.GetTerminationReconciliationSignature(contract.Id, second.Id, draft.Id, default)).Result);
        Assert.Single(await db.ObjectAuditEvents.Where(item => item.Action == "TERMINATION_ACT_DISPUTE_PROTOCOL_RECORDED").ToArrayAsync());
        var disputeFiles = Value(await controller.GetTerminationReconciliationDisputeProtocol(contract.Id, second.Id, draft.Id, default));
        Assert.Equal(replacement.Id, disputeFiles.SignedAct.Id);
        Assert.Equal(protocolFile.Id, disputeFiles.Protocol.Id);
        var archivedDispute = Assert.Single(Value(await controller.GetTerminationReconciliationVersions(contract.Id, draft.Id, default)).Items,
            item => item.Id == second.Id);
        Assert.Equal(disputed, archivedDispute.Objection);
        Assert.Null(archivedDispute.SignatureRecordedAtUtc);

        var caseController = new CasesV2Controller(db, caseDocumentStorage: TerminationEvidenceTestData.Storage)
        {
            ControllerContext = controller.ControllerContext,
        };
        Assert.IsType<ConflictObjectResult>(await caseController.DeleteDocument(matching.Id, right.Id, default));
        Assert.IsType<ConflictObjectResult>(await caseController.DeleteDocument(matching.Id, replacement.Id, default));
        Assert.IsType<ConflictObjectResult>(await caseController.DeleteDocument(matching.Id, protocolFile.Id, default));
        Assert.IsType<ConflictObjectResult>(await caseController.Delete(matching.Id, default));
        await Assert.ThrowsAnyAsync<DbException>(() => db.ClientCaseDocuments.Where(item => item.Id == right.Id).ExecuteDeleteAsync());
        await Assert.ThrowsAnyAsync<DbException>(() => db.ClientCaseDocuments.Where(item => item.Id == protocolFile.Id).ExecuteDeleteAsync());

        var restricted = new User
        {
            Email = "read-only-termination@example.test",
            FullName = "Сотрудник без доступа к делам",
            IsEmployee = true,
            IsActive = true,
            IsApproved = true,
            PasswordHash = "test",
            Role = new Role { Name = "termination-finance-only" },
        };
        foreach (var section in new[] { RolePermissionCatalog.Contracts, RolePermissionCatalog.Accounts, RolePermissionCatalog.Acts,
                     RolePermissionCatalog.Payments, RolePermissionCatalog.Clients, RolePermissionCatalog.LegalEntities })
            restricted.Role!.Permissions.Add(new() { Section = section, CanView = true, CanEdit = true, ViewScope = DataVisibilityScope.All });
        db.Add(restricted);
        await db.SaveChangesAsync();
        db.Add(new UserCompanyAccess { UserId = restricted.Id, LegalEntityId = company.Id });
        await db.SaveChangesAsync();
        Assert.IsType<ForbidResult>((await Controller(db, restricted.Id)
            .GetTerminationReconciliationSignature(contract.Id, first.Id, draft.Id, default)).Result);
        Assert.IsType<ForbidResult>((await Controller(db, restricted.Id)
            .GetTerminationReconciliationDisputeProtocol(contract.Id, second.Id, draft.Id, default)).Result);

        // The association was checked when recorded. The retained proof still belongs to the same party after un-linking the case.
        await db.ClientCaseContracts.Where(item => item.ClientCaseId == matching.Id && item.ContractId == contract.Id).ExecuteDeleteAsync();
        Assert.Equal(download, Value(await controller.GetTerminationReconciliationSignature(contract.Id, first.Id, draft.Id, default)));
        Assert.Equal(disputeFiles, Value(await controller.GetTerminationReconciliationDisputeProtocol(contract.Id, second.Id, draft.Id, default)));

        ContractTerminationReconciliationVersion Archive(ContractTerminationProcess process, char digest) => new()
        {
            Id = Guid.NewGuid(),
            Process = process,
            CompanyId = company.Id,
            ClientId = matching.ClientId,
            LegalEntityId = matching.LegalEntityId,
            PeriodFrom = from,
            PeriodTo = through,
            ContentSha256 = new string(digest, 64),
            SnapshotJson = "{}",
            Pdf = "%PDF-1.4 archived"u8.ToArray(),
            PreparedAtUtc = DateTime.UnixEpoch,
            PreparedByUserId = actorId,
        };

        Task<ActionResult<ContractTerminationReconciliationSignatureDto>> Save(Guid versionId, RecordContractTerminationReconciliationSignature input)
            => controller.RecordTerminationReconciliationSignature(contract.Id, versionId, input, default);

        Task<ActionResult<ContractTerminationReconciliationObjectionDto>> Protocol(Guid versionId, RecordContractTerminationReconciliationDisputeProtocolRequest input)
            => controller.RecordTerminationReconciliationDisputeProtocol(contract.Id, versionId, input, default);

        static ContractTerminationDisputeDocumentRequest Reference(ClientCaseDocument document)
            => new(document.ClientCaseId, document.Id, document.Version);
    }

    private static ClientCaseDocument File(ClientCase clientCase, string name, int version, string path = "synthetic/present.pdf", string media = "application/pdf") => new()
    {
        ClientCase = clientCase,
        OriginalFileName = name,
        StoredFileName = name,
        DocumentKey = $"manual:{Guid.NewGuid():N}",
        Version = version,
        StoragePath = path,
        ContentType = media,
        DocumentType = "Подписанный акт сверки",
        Status = "Получен",
        SizeBytes = 100,
    };

    private static ContractsController Controller(PaymentContext db, int userId)
        => new(db, new FormRequirementsService(db), caseDocumentStorage: TerminationEvidenceTestData.Storage)
        {
            ControllerContext = new ControllerContext
            {
                HttpContext = new DefaultHttpContext
                {
                    User = new ClaimsPrincipal(new ClaimsIdentity([new Claim(ClaimTypes.NameIdentifier, userId.ToString())], "test")),
                },
            },
        };

    private static T Value<T>(ActionResult<T> result)
        => Assert.IsType<T>(Assert.IsType<OkObjectResult>(result.Result).Value);
}
