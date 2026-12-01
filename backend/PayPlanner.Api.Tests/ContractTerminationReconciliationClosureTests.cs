using System.Security.Claims;
using System.Text.Json;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Clients;
using PayPlanner.Api.Services.Notifications;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class ContractTerminationReconciliationClosureTests(PostgreSqlModelTemplate template) : IClassFixture<PostgreSqlModelTemplate>
{
    [Theory]
    [InlineData(false, false)]
    [InlineData(false, true)]
    [InlineData(true, false)]
    [InlineData(true, true)]
    public async Task ClosesOnlyWithCurrentExactSignedActAndAuditsTheUsedProof(bool postgres, bool organization)
    {
        await using var fixture = await BankImportProvenanceModelTests.ModelDatabase.CreateFromModelTemplateAsync(postgres, template);
        var db = fixture.Db;
        const int actorId = 501;
        await TerminationEvidenceTestData.EnableCaseAccessAsync(db, actorId);
        var company = new LegalEntity { ShortName = "Фирма для завершения сверки" };
        var client = new Client { Name = "Физическое лицо", IsActive = true };
        var entity = new LegalEntity { ShortName = "Контрагент-организация" };
        db.AddRange(company, client, entity);
        await db.SaveChangesAsync();
        db.Add(new SystemSetting { Key = "legalEntities.mainCompanyId", Value = company.Id.ToString() });

        var contract = new Contract
        {
            Number = "ТЕСТ-ЗАКРЫТИЕ-СВЕРКИ",
            Date = new DateTime(2026, 5, 1),
            Status = ContractStatus.Concluded,
            SellerCompanyId = company.Id,
        };
        if (organization) contract.LegalEntityContracts.Add(new() { LegalEntityId = entity.Id });
        else contract.ClientContracts.Add(new() { ClientId = client.Id });
        db.Add(contract);
        await db.SaveChangesAsync();

        var act = new Act
        {
            Number = "СИН-АКТ-1",
            Date = new DateTime(2026, 5, 17),
            Amount = 120m,
            Status = ActStatus.Signed,
            ClientId = organization ? null : client.Id,
            LegalEntityId = organization ? entity.Id : null,
            SellerCompanyId = company.Id,
        };
        db.Add(act);
        await db.SaveChangesAsync();
        db.ContractActs.Add(new ContractAct { ContractId = contract.Id, ActId = act.Id });
        await db.SaveChangesAsync();

        var confirmation = await TerminationEvidenceTestData.AddDocumentAsync(db, contract.Id);
        var controller = Controller(actorId);
        var request = new TerminateContractRequest
        {
            TerminationDate = new DateTime(2026, 5, 28),
            Terms = "Условия закрытия",
            ExpectedVersion = (await Check()).Version,
            ConfirmationDocumentId = confirmation.Id,
        };

        Assert.IsType<ConflictObjectResult>((await controller.Terminate(contract.Id, request, default)).Result);
        Assert.Empty(await db.ContractTerminationProcesses.AsNoTracking().ToArrayAsync());
        await AssertStillOpen();

        await PrepareAct();
        var first = request.ReconciliationVersionId!.Value;
        Assert.Equal(first, Value(await Readiness()).VersionId);
        Assert.IsType<ConflictObjectResult>((await Readiness(new DateOnly(2026, 5, 29))).Result);
        request.TerminationDate = request.TerminationDate.AddDays(1);
        Assert.IsType<ConflictObjectResult>((await controller.Terminate(contract.Id, request, default)).Result);
        request.TerminationDate = request.TerminationDate.AddDays(-1);

        var currentAct = await db.Acts.FindAsync(act.Id);
        currentAct!.Amount = 170m;
        await db.SaveChangesAsync();
        request.ExpectedVersion = (await Check()).Version;
        var noLongerCurrent = Assert.IsType<ConflictObjectResult>((await Readiness()).Result);
        Assert.Contains("Акт сверки изменился", JsonSerializer.Serialize(noLongerCurrent.Value, new JsonSerializerOptions
        {
            Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
        }));
        Assert.IsType<ConflictObjectResult>((await controller.Terminate(contract.Id, request, default)).Result);
        await AssertStillOpen();

        await TerminationEvidenceTestData.PrepareSignedTerminationActAsync(db, controller, contract.Id, request, sign: false);
        var disputedVersion = request.ReconciliationVersionId!.Value;
        var report = new ContractTerminationReconciliationObjectionRequest(request.DraftId!.Value, request.DraftVersion!.Value, "  Клиент оспаривает сумму по акту.  ");
        var agreement = new ResolveContractTerminationReconciliationObjectionRequest(report.DraftId, report.DraftVersion, true);
        var escalation = new EscalateContractTerminationReconciliationObjectionRequest(report.DraftId, report.DraftVersion);
        var rejection = new RejectContractTerminationReconciliationObjectionRequest(report.DraftId, report.DraftVersion,
            "  Начисление подтверждено подписанным актом.\r\nОплата учтена в выписке.  ");
        Assert.IsType<ConflictObjectResult>((await Record(first, report)).Result);
        Assert.IsType<NotFoundResult>((await Record(Guid.NewGuid(), report)).Result);
        Assert.IsType<ConflictObjectResult>((await Record(disputedVersion, report with { DraftVersion = Guid.NewGuid() })).Result);
        Assert.IsType<BadRequestObjectResult>((await Record(disputedVersion, report with { Details = " " })).Result);
        var submittedAt = DateTime.UtcNow.AddDays(-12);
        db.ContractTerminationReconciliationEmails.Add(new ContractTerminationReconciliationEmail
        {
            VersionId = disputedVersion,
            AttemptId = Guid.NewGuid(),
            State = ContractTerminationReconciliationEmail.Sent,
            Recipient = "termination-dispute@example.test",
            RequestedByUserId = actorId,
            RequestedAtUtc = submittedAt,
            CheckedAtUtc = submittedAt,
        });
        await db.SaveChangesAsync();
        Assert.True((await TerminationReconciliationSignatureTasks.SyncAsync(db, DateTime.UtcNow, null, default)).Changed);
        var objection = Value(await Record(disputedVersion, report));
        var tracked = await db.ContractTerminationReconciliationEmails.AsNoTracking().Include(item => item.SignatureTask)
            .Include(item => item.EscalationTask).SingleAsync(item => item.VersionId == disputedVersion);
        Assert.Equal("done", tracked.SignatureTask?.Status);
        Assert.Equal("done", tracked.EscalationTask?.Status);
        Assert.False(await TerminationReconciliationSignatureTasks.Waiting(db).AnyAsync());
        Assert.Equal(report.Details!.Trim(), objection.Details);
        Assert.Equal(objection, Value(await Record(disputedVersion, report)));
        Assert.IsType<ConflictObjectResult>((await Record(disputedVersion, report with { Details = "Другая сумма" })).Result);
        Assert.Equal(objection, await ListObjection());
        Assert.IsType<NotFoundResult>((await Escalate(first, escalation)).Result);
        Assert.IsType<ConflictObjectResult>((await Escalate(disputedVersion, escalation with { DraftVersion = Guid.NewGuid() })).Result);
        Assert.IsType<ConflictObjectResult>((await Escalate(disputedVersion, escalation)).Result);
        Assert.Null((await ListObjection()).EscalatedAtUtc);
        const int escalationRecipientId = 502;
        var department = new DepartmentDictionaryItem { Name = "Отдел разбора сверки", IsActive = true };
        db.Add(department);
        await db.SaveChangesAsync();
        var reviewerRole = new Role { Name = "termination-reconciliation-manager" };
        foreach (var section in new[] { RolePermissionCatalog.Contracts, RolePermissionCatalog.Accounts, RolePermissionCatalog.Acts,
                     RolePermissionCatalog.Payments, RolePermissionCatalog.Clients, RolePermissionCatalog.LegalEntities,
                     RolePermissionCatalog.Tasks, RolePermissionCatalog.Cases })
            reviewerRole.Permissions.Add(new() { Section = section, CanView = true, CanEdit = true, ViewScope = DataVisibilityScope.All });
        var submitter = await db.Users.FindAsync(actorId);
        submitter!.DepartmentId = department.Id;
        db.Add(new User
        {
            Id = escalationRecipientId,
            Email = "termination-reconciliation-manager@example.test",
            FullName = "Руководитель сверки",
            Role = reviewerRole,
            PasswordHash = "synthetic",
            IsActive = true,
            IsApproved = true,
            IsEmployee = true,
            DepartmentId = department.Id,
        });
        await db.SaveChangesAsync();
        db.AddRange(new UserCompanyAccess { UserId = escalationRecipientId, LegalEntityId = company.Id }, new SystemSetting
        {
            Key = ContractExpirationRecipientSettings.SettingKey,
            Value = ContractExpirationRecipientSettings.Serialize(new()
            {
                DepartmentManagersEnabled = true,
                DepartmentManagers = [new() { DepartmentId = department.Id, ManagerUserId = escalationRecipientId }],
            }),
        });
        await db.SaveChangesAsync();
        var escalationResult = Value(await Escalate(disputedVersion, escalation));
        Assert.NotNull(escalationResult.EscalatedAtUtc);
        Assert.Equal(escalationResult, Value(await Escalate(disputedVersion, escalation)));
        Assert.Equal(escalationResult, await ListObjection());
        var escalationTask = await db.TaskJournalItems.AsNoTracking()
            .SingleAsync(item => item.Title == "Рассмотреть разногласия по акту сверки");
        Assert.Equal(escalationRecipientId, escalationTask.AssigneeUserId);
        Assert.Equal(TaskClientBillingClassification.Internal, escalationTask.ClientBillingClassification);
        Assert.Equal("new", escalationTask.Status);
        Assert.NotNull(escalationTask.Description);
        Assert.DoesNotContain(objection.Details, escalationTask.Description);
        Assert.IsType<NotFoundResult>((await Reject(first, rejection)).Result);
        Assert.IsType<ConflictObjectResult>((await Reject(disputedVersion, rejection with { DraftVersion = Guid.NewGuid() })).Result);
        Assert.IsType<BadRequestObjectResult>((await Reject(disputedVersion, rejection with { Reason = " " })).Result);
        var writtenResponse = Value(await Reject(disputedVersion, rejection));
        Assert.Contains(contract.Number, writtenResponse.Body);
        Assert.Contains("Начисление подтверждено подписанным актом.\nОплата учтена в выписке.", writtenResponse.Body);
        Assert.Equal(writtenResponse, Value(await Reject(disputedVersion, rejection)));
        Assert.IsType<ConflictObjectResult>((await Reject(disputedVersion, rejection with { Reason = "Изменённый ответ" })).Result);
        Assert.IsType<NotFoundResult>((await controller.GetTerminationReconciliationObjectionRejection(
            contract.Id, disputedVersion, Guid.NewGuid(), default)).Result);
        Assert.Equal(writtenResponse, Value(await controller.GetTerminationReconciliationObjectionRejection(
            contract.Id, disputedVersion, report.DraftId, default)));
        Assert.Equal(writtenResponse.RecordedAtUtc, (await ListObjection()).RejectedAtUtc);
        Assert.Equal(writtenResponse.RecordedAtUtc, Value(await Escalate(disputedVersion, escalation)).RejectedAtUtc);
        Assert.Equal(1, await db.ContractTerminationReconciliationRejections.AsNoTracking().CountAsync());
        var requestAcceptance = new RequestContractTerminationReconciliationAcceptance(report.DraftId, report.DraftVersion, null,
            "После сверки уточнили сумму подписанного акта.");
        Assert.IsType<ConflictObjectResult>((await RequestAcceptance(requestAcceptance)).Result);
        await AssertOpenObjectionBlocksClosure();

        // An older signature for a calculation that becomes current again cannot settle a later objection.
        await SetActAmount(120m);
        request.ReconciliationVersionId = first;
        await AssertOpenObjectionBlocksClosure();
        Assert.IsType<ConflictObjectResult>((await Resolve(agreement)).Result);
        await SetActAmount(175m);
        var pending = Value(await RequestAcceptance(requestAcceptance));
        Assert.Equal(170m, pending.ArchivedBalance);
        Assert.Equal(175m, pending.ProposedBalance);
        Assert.Null(pending.Snapshot.ReviewVersion);
        Assert.False(pending.CanDecide);
        AssertSameAcceptance(pending, Value(await RequestAcceptance(requestAcceptance)));
        var decision = new DecideContractTerminationReconciliationAcceptance(report.DraftId, report.DraftVersion, pending.Id, true, null);
        Assert.IsType<ForbidResult>((await controller.DecideTerminationReconciliationAcceptance(contract.Id, disputedVersion, decision, default)).Result);
        var reviewer = Controller(escalationRecipientId);
        Assert.True(Value(await reviewer.GetTerminationReconciliationAcceptance(contract.Id, disputedVersion, report.DraftId, default)).Current!.CanDecide);
        var needsApproval = Assert.IsType<ConflictObjectResult>((await Resolve(agreement)).Result);
        Assert.Contains("ещё не рассмотрел", JsonSerializer.SerializeToElement(needsApproval.Value).GetProperty("message").GetString());
        await SetActAmount(180m);
        Assert.IsType<ConflictObjectResult>((await Decide(decision)).Result);
        Assert.IsType<BadRequestObjectResult>((await Decide(decision with { Approve = false })).Result);
        var returned = Value(await Decide(decision with { Approve = false, Comment = "Сверьте последнюю правку" }));
        Assert.Equal(ContractTerminationReconciliationAcceptance.Returned, returned.Decision);
        await SetActAmount(175m);
        await PrepareAct();
        var latest = request.ReconciliationVersionId!.Value;
        var returnedCalculation = Assert.IsType<ConflictObjectResult>((await Resolve(agreement)).Result);
        Assert.Contains("вернул запрос", JsonSerializer.SerializeToElement(returnedCalculation.Value).GetProperty("message").GetString());
        var corrected = Value(await RequestAcceptance(requestAcceptance with { PreviousId = pending.Id }));
        Assert.NotEqual(pending.Id, corrected.Id);
        Assert.IsType<ConflictObjectResult>((await Decide(decision)).Result);
        var approved = Value(await Decide(decision with { AcceptanceId = corrected.Id }));
        Assert.Equal(ContractTerminationReconciliationAcceptance.Approved, approved.Decision);
        AssertSameAcceptance(approved, Value(await Decide(decision with { AcceptanceId = corrected.Id })));
        Assert.Equal(2, await db.ContractTerminationReconciliationAcceptances.AsNoTracking().CountAsync());
        Assert.NotNull(await db.ContractTerminationReconciliationAcceptances.AsNoTracking().Where(item => item.Id == pending.Id)
            .Select(item => item.SupersededAtUtc).SingleAsync());
        await SetActAmount(170m);
        var restored = Value(await RequestAcceptance(requestAcceptance with { PreviousId = corrected.Id }));
        Assert.Equal(restored.ArchivedBalance, restored.ProposedBalance);
        await SetActAmount(175m);
        var replacement = Value(await RequestAcceptance(requestAcceptance with { PreviousId = restored.Id }));
        approved = Value(await Decide(decision with { AcceptanceId = replacement.Id }));
        await SetActAmount(180m);
        await PrepareAct();
        var unapprovedCalculation = Assert.IsType<ConflictObjectResult>((await Resolve(agreement)).Result);
        Assert.Contains("новый запрос на согласование", JsonSerializer.SerializeToElement(unapprovedCalculation.Value).GetProperty("message").GetString());
        await SetActAmount(175m);
        request.ReconciliationVersionId = latest;
        Assert.NotEqual(first, latest);
        Assert.NotEqual(disputedVersion, latest);
        await AssertOpenObjectionBlocksClosure();
        Assert.IsType<BadRequestObjectResult>((await Resolve(agreement with { Confirmed = false })).Result);
        Assert.IsType<ConflictObjectResult>((await Resolve(agreement with { DraftVersion = Guid.NewGuid() })).Result);

        var proof = await db.ContractTerminationReconciliationSignatures.AsNoTracking().SingleAsync(item => item.VersionId == latest);
        var signedFile = await db.ClientCaseDocuments.FindAsync(proof.SignedDocumentId);
        signedFile!.StoragePath = "synthetic/missing.pdf";
        await db.SaveChangesAsync();
        Assert.IsType<ConflictObjectResult>((await Resolve(agreement)).Result);
        Assert.Null((await ListObjection()).ResolvedAtUtc);
        signedFile.StoragePath = "synthetic/present.pdf";
        await db.SaveChangesAsync();
        var resolved = Value(await Resolve(agreement));
        Assert.NotNull(resolved.ResolvedAtUtc);
        Assert.Equal(latest, resolved.ResolutionVersionId);
        Assert.Equal(resolved, Value(await Resolve(agreement)));
        Assert.Equal(resolved, await ListObjection());
        Assert.IsType<ConflictObjectResult>((await Escalate(disputedVersion, escalation)).Result);
        Assert.IsType<ConflictObjectResult>((await Reject(disputedVersion, rejection)).Result);
        Assert.Equal(writtenResponse.RecordedAtUtc, resolved.RejectedAtUtc);
        Assert.Equal("done", await db.TaskJournalItems.Where(item => item.Id == escalationTask.Id).Select(item => item.Status).SingleAsync());
        var history = await db.ObjectAuditEvents.AsNoTracking().Where(item => item.Action == "TERMINATION_ACT_DISPUTED"
            || item.Action == "TERMINATION_ACT_DISPUTE_RESOLVED" || item.Action == "TERMINATION_ACT_DISPUTE_ESCALATED"
            || item.Action == "TERMINATION_ACT_DISPUTE_REJECTED").ToArrayAsync();
        Assert.Equal(4, history.Length);
        Assert.All(history, item => Assert.Equal(actorId, item.ActorUserId));
        Assert.Equal(latest, Value(await Readiness()).VersionId);
        request.ReconciliationVersionId = first;
        Assert.IsType<ConflictObjectResult>((await controller.Terminate(contract.Id, request, default)).Result);
        request.ReconciliationVersionId = latest;

        signedFile = await db.ClientCaseDocuments.FindAsync(proof.SignedDocumentId);
        signedFile!.StoragePath = "synthetic/missing.pdf";
        await db.SaveChangesAsync();
        Assert.IsType<ConflictObjectResult>((await Readiness()).Result);
        Assert.IsType<ConflictObjectResult>((await controller.Terminate(contract.Id, request, default)).Result);
        await AssertStillOpen();

        signedFile = await db.ClientCaseDocuments.FindAsync(proof.SignedDocumentId);
        signedFile!.StoragePath = "synthetic/present.pdf";
        await db.SaveChangesAsync();
        var closed = Value(await controller.Terminate(contract.Id, request, default));
        Assert.Equal(ContractStatus.Terminated, closed.Status);
        Assert.Equal(request.TerminationDate, closed.TerminationDate);

        var draft = await db.ContractTerminationProcesses.AsNoTracking().SingleAsync(item => item.Id == request.DraftId);
        Assert.NotNull(draft.CompletedAtUtc);
        Assert.Equal(confirmation.Id, draft.ConfirmationDocumentId);
        Assert.IsType<ConflictObjectResult>((await controller.Terminate(contract.Id, request, default)).Result);
        var record = await db.ObjectAuditEvents.AsNoTracking().SingleAsync(item => item.Action == "TERMINATION_CLOSED_WITH_ACT");
        using var details = JsonDocument.Parse(record.MetadataJson!);
        Assert.Equal(latest, details.RootElement.GetProperty("ReconciliationVersionId").GetGuid());
        Assert.Equal(proof.SignedDocumentId, details.RootElement.GetProperty("DocumentId").GetInt32());
        Assert.Equal(proof.SignedDocumentVersion, details.RootElement.GetProperty("DocumentVersion").GetInt32());
        Assert.Equal(request.DraftId!.Value, details.RootElement.GetProperty("DraftId").GetGuid());
        Assert.Equal(3, await db.ContractTerminationReconciliationSignatures.CountAsync());
        Assert.IsType<ConflictObjectResult>((await Readiness()).Result);
        Assert.Equal(writtenResponse, Value(await controller.GetTerminationReconciliationObjectionRejection(
            contract.Id, disputedVersion, report.DraftId, default)));
        AssertSameAcceptance(approved,
            Value(await controller.GetTerminationReconciliationAcceptance(contract.Id, disputedVersion, report.DraftId, default)).Current!);

        static void AssertSameAcceptance(ContractTerminationReconciliationAcceptanceDto expected, ContractTerminationReconciliationAcceptanceDto actual)
        {
            Assert.Equal<ContractTerminationReconciliationRowDto>(expected.Snapshot.Rows, actual.Snapshot.Rows);
            Assert.Equal(expected with { Snapshot = expected.Snapshot with { Rows = actual.Snapshot.Rows } }, actual);
        }

        ContractsController Controller(int userId) => new(db, new FormRequirementsService(db), caseDocumentStorage: TerminationEvidenceTestData.Storage)
        {
            ControllerContext = new ControllerContext
            {
                HttpContext = new DefaultHttpContext
                {
                    User = new ClaimsPrincipal(new ClaimsIdentity([new Claim(ClaimTypes.NameIdentifier, userId.ToString())], "test")),
                },
            },
        };
        Task PrepareAct() => TerminationEvidenceTestData.PrepareSignedTerminationActAsync(db, controller, contract.Id, request);

        Task<ActionResult<ContractTerminationReconciliationAcceptanceDto>> RequestAcceptance(RequestContractTerminationReconciliationAcceptance input)
            => controller.RequestTerminationReconciliationAcceptance(contract.Id, disputedVersion, input, default);

        Task<ActionResult<ContractTerminationReconciliationAcceptanceDto>> Decide(DecideContractTerminationReconciliationAcceptance input)
            => reviewer.DecideTerminationReconciliationAcceptance(contract.Id, disputedVersion, input, default);

        Task<ActionResult<ContractTerminationReconciliationObjectionDto>> Record(Guid version, ContractTerminationReconciliationObjectionRequest input)
            => controller.RecordTerminationReconciliationObjection(contract.Id, version, input, default);

        Task<ActionResult<ContractTerminationReconciliationObjectionDto>> Resolve(ResolveContractTerminationReconciliationObjectionRequest input)
            => controller.ResolveTerminationReconciliationObjection(contract.Id, disputedVersion, input, default);

        Task<ActionResult<ContractTerminationReconciliationObjectionDto>> Escalate(Guid version, EscalateContractTerminationReconciliationObjectionRequest input)
            => controller.EscalateTerminationReconciliationObjection(contract.Id, version, input, default);

        Task<ActionResult<ContractTerminationReconciliationRejectionDto>> Reject(Guid version, RejectContractTerminationReconciliationObjectionRequest input)
            => controller.RejectTerminationReconciliationObjection(contract.Id, version, input, default);

        async Task<ContractTerminationReconciliationObjectionDto> ListObjection()
        {
            var archive = Value(await controller.GetTerminationReconciliationVersions(contract.Id, report.DraftId, default));
            return Assert.Single(archive.Items, item => item.Id == disputedVersion).Objection!;
        }

        async Task AssertOpenObjectionBlocksClosure()
        {
            var readiness = Assert.IsType<ConflictObjectResult>((await Readiness()).Result);
            Assert.Contains("открытые разногласия", JsonSerializer.Serialize(readiness.Value, new JsonSerializerOptions
            {
                Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
            }));
            Assert.IsType<ConflictObjectResult>((await controller.Terminate(contract.Id, request, default)).Result);
            await AssertStillOpen();
        }

        async Task SetActAmount(decimal amount)
        {
            var item = await db.Acts.FindAsync(act.Id);
            item!.Amount = amount;
            await db.SaveChangesAsync();
            request.ExpectedVersion = (await Check()).Version;
        }

        async Task<ContractTerminationCheckDto> Check()
            => Value(await controller.GetTerminationCheck(contract.Id, default));

        Task<ActionResult<ContractTerminationReconciliationReadinessDto>> Readiness(DateOnly? date = null)
            => controller.GetTerminationReconciliationReadiness(contract.Id, request.DraftId!.Value, request.DraftVersion!.Value,
                date ?? DateOnly.FromDateTime(request.TerminationDate), default);

        async Task AssertStillOpen()
        {
            var unchanged = await db.Contracts.AsNoTracking().SingleAsync(item => item.Id == contract.Id);
            Assert.Equal(ContractStatus.Concluded, unchanged.Status);
            Assert.Null(unchanged.TerminationDate);
            Assert.False(await db.ContractTerminationProcesses.AnyAsync(item => item.CompletedAtUtc.HasValue));
            Assert.False(await db.ObjectAuditEvents.AnyAsync(item => item.Action == "TERMINATION_CLOSED_WITH_ACT"));
        }
    }

    private static T Value<T>(ActionResult<T> result)
        => Assert.IsType<T>(Assert.IsType<OkObjectResult>(result.Result).Value);
}
