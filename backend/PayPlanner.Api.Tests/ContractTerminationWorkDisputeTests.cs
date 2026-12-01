using System.Security.Claims;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Invoices;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class ContractTerminationWorkDisputeTests(PostgreSqlModelTemplate template) : IClassFixture<PostgreSqlModelTemplate>
{
    [Theory]
    [InlineData(false, "meeting", false)]
    [InlineData(false, "details", false)]
    [InlineData(false, "details", true)]
    [InlineData(false, "manager", false)]
    [InlineData(true, "meeting", false)]
    [InlineData(true, "details", false)]
    [InlineData(true, "details", true)]
    [InlineData(true, "manager", false)]
    public async Task PersistsWorkDisputeBlocksLaterStepsAndResumesAfterCurrentClientProof(bool postgres, string action, bool uncertain)
    {
        await using var fixture = await BankImportProvenanceModelTests.ModelDatabase.CreateFromModelTemplateAsync(postgres, template);
        var db = fixture.Db;
        const int actor = 501;
        const int manager = 502;
        await TerminationEvidenceTestData.EnableCaseAccessAsync(db, actor);
        if (action == "manager") await TerminationEvidenceTestData.EnableCaseAccessAsync(db, manager);
        var company = new LegalEntity { ShortName = "Синтетическая компания" };
        var client = new Client { Name = "Синтетический клиент", IsActive = true, Email = "synthetic@example.test" };
        db.AddRange(company, client);
        await db.SaveChangesAsync();
        db.Add(new SystemSetting { Key = "legalEntities.mainCompanyId", Value = company.Id.ToString() });
        var date = new DateTime(2026, 5, 20);
        var day = DateOnly.FromDateTime(date);
        var contract = new Contract
        {
            Number = "СПОР-ТЕСТ",
            Date = date.AddDays(-7),
            Status = ContractStatus.Concluded,
            SellerCompanyId = company.Id,
            ClientContracts = { new() { ClientId = client.Id } },
        };
        db.Contracts.Add(contract);
        await db.SaveChangesAsync();
        var linkedCase = new ClientCase
        {
            Title = "Дело по договору",
            ClientId = client.Id,
            ClientCaseContracts = { new() { ContractId = contract.Id } },
        };
        var otherCase = new ClientCase { Title = "Другое дело того же клиента", ClientId = client.Id };
        db.AddRange(linkedCase, otherCase);
        await db.SaveChangesAsync();
        var oldProof = await AddProof(linkedCase.Id, DateTime.UnixEpoch, "old");

        var mail = new CapturingWorkDetailsMail(uncertain);
        var controller = new ContractsController(db, new FormRequirementsService(db), emailService: mail,
            caseDocumentStorage: TerminationEvidenceTestData.Storage)
        {
            ControllerContext = new ControllerContext
            {
                HttpContext = new DefaultHttpContext
                {
                    User = new ClaimsPrincipal(new ClaimsIdentity([new Claim(ClaimTypes.NameIdentifier, actor.ToString())], "test")),
                },
            },
        };
        var check = Value(await controller.GetTerminationCheck(contract.Id, default));
        var draft = Value(await controller.SaveTerminationDraft(contract.Id, new SaveContractTerminationDraftRequest
        {
            TerminationDate = date,
            Terms = "Согласовать объём работ",
            ReviewedVersion = check.Version,
        }, default));
        var version = await ConfirmWork(draft.Version, 240m);
        var before = Value(await controller.GetTerminationWork(contract.Id, draft.Id, version, default));
        var command = new RecordContractTerminationWorkDisputeRequest(draft.Id, version, linkedCase.Id, action, "Клиент оспаривает этап.");
        Assert.IsType<BadRequestObjectResult>((await controller.RecordTerminationWorkDispute(contract.Id,
            command with { CaseId = otherCase.Id }, default)).Result);
        var open = Value(await controller.RecordTerminationWorkDispute(contract.Id, command, default));
        Assert.Equal(open, Value(await controller.RecordTerminationWorkDispute(contract.Id, command, default)));
        var task = await db.TaskJournalItems.AsNoTracking().SingleAsync();
        Assert.Equal(linkedCase.Id, task.ClientCaseId);
        Assert.Equal(action == "manager" ? manager : actor, task.AssigneeUserId);
        Assert.Equal(action == "manager" ? """["inApp","max"]""" : """["inApp"]""", task.ChannelsJson);
        Assert.Equal(TaskClientBillingClassification.Internal, task.ClientBillingClassification);
        Assert.Equal(ContractTerminationProcess.WorkDisputeStep,
            await db.ContractTerminationProcesses.Select(item => item.Step).SingleAsync());
        Assert.IsType<ConflictObjectResult>((await controller.CreateTerminationServiceAct(contract.Id,
            new(draft.Id, open.DraftVersion, before.ServiceAct!.Version!), default)).Result);
        var readiness = Assert.IsType<ConflictObjectResult>((await controller.GetTerminationReconciliationReadiness(
            contract.Id, draft.Id, open.DraftVersion, day, default)).Result);
        Assert.Contains("оспаривает объём работ", readiness.Value!.ToString());
        var reconciliation = Value(await controller.GetTerminationReconciliation(contract.Id, day, default));
        Assert.IsType<ConflictObjectResult>((await controller.SaveTerminationReconciliationVersion(contract.Id,
            new(draft.Id, open.DraftVersion, day, reconciliation.ReviewVersion, true), new ForbiddenPdf(), default)).Result);
        Assert.Empty(await db.Acts.ToArrayAsync());

        if (action == "details")
        {
            var letter = Value(await controller.GetTerminationWork(contract.Id, draft.Id, open.DraftVersion, default)).Dispute!.Letter!;
            Assert.Equal(client.Email, letter.Recipient);
            Assert.Contains("Подготовка документов", letter.Body);
            var send = new SendContractTerminationWorkDetailsRequest(draft.Id, open.DraftVersion, open.Dispute.Id, linkedCase.Id, letter.Version);
            Assert.IsType<ConflictObjectResult>((await controller.SendTerminationWorkDisputeDetails(contract.Id,
                send with { Version = before.Version }, default)).Result);
            var delivered = Value(await controller.SendTerminationWorkDisputeDetails(contract.Id, send, default));
            Assert.Equal(uncertain ? ContractTerminationConfirmationRequest.Uncertain : ContractTerminationConfirmationRequest.Sent,
                delivered.Dispute.DeliveryState);
            Assert.Equal(delivered, Value(await controller.SendTerminationWorkDisputeDetails(contract.Id, send, default)));
            Assert.Equal(1, mail.Calls);
            Assert.Equal(letter.Body, mail.Body);
        }

        version = await ConfirmWork(open.DraftVersion, 200m);
        var stillOpen = Value(await controller.GetTerminationWork(contract.Id, draft.Id, version, default));
        Assert.Equal(open.Dispute.Id, stillOpen.Dispute?.Id);
        Assert.Null(stillOpen.Dispute?.ResolvedAtUtc);
        var resolution = new ResolveContractTerminationWorkDisputeRequest(draft.Id, version, open.Dispute.Id, oldProof.Id, oldProof.Version,
            "Клиент согласовал уточнённый этап", true);
        Assert.IsType<ConflictObjectResult>((await controller.ResolveTerminationWorkDispute(contract.Id, resolution, default)).Result);
        var proof = await AddProof(linkedCase.Id, DateTime.UtcNow, "new");
        var resolved = Value(await controller.ResolveTerminationWorkDispute(contract.Id,
            resolution with { DocumentId = proof.Id, DocumentVersion = proof.Version }, default));
        Assert.NotNull(resolved.Dispute.ResolvedAtUtc);
        Assert.Equal(proof.Id, resolved.Dispute.Evidence?.Id);
        Assert.Equal("done", await db.TaskJournalItems.AsNoTracking().Select(item => item.Status).SingleAsync());
        Assert.Equal(ContractTerminationProcess.ConditionsStep,
            await db.ContractTerminationProcesses.Select(item => item.Step).SingleAsync());
        Assert.Equal("available", Value(await controller.GetTerminationWork(contract.Id, draft.Id, resolved.DraftVersion, default)).ServiceAct?.State);
        Assert.Single(await db.ObjectAuditEvents.Where(item => item.Action == "TERMINATION_WORK_DISPUTE_OPENED").ToArrayAsync());
        Assert.Single(await db.ObjectAuditEvents.Where(item => item.Action == "TERMINATION_WORK_DISPUTE_RESOLVED").ToArrayAsync());
        if (action != "details") Assert.Equal(0, mail.Calls);

        async Task<ClientCaseDocument> AddProof(int caseId, DateTime uploadedAt, string key)
        {
            var proof = new ClientCaseDocument
            {
                ClientCaseId = caseId,
                DocumentType = "Переписка",
                Status = "Получен",
                DocumentKey = $"work:{key}",
                OriginalFileName = "response.pdf",
                StoredFileName = "response.pdf",
                StoragePath = "synthetic/present.pdf",
                ContentType = "application/pdf",
                SizeBytes = 70,
                Version = 1,
                UploadedAt = uploadedAt,
            };
            db.ClientCaseDocuments.Add(proof);
            await db.SaveChangesAsync();
            return proof;
        }

        async Task<Guid> ConfirmWork(Guid currentVersion, decimal rate)
        {
            var source = Value(await controller.GetTerminationWork(contract.Id, draft.Id, currentVersion, default));
            CalculateContractTerminationWorkRequest Calculation(string? reviewed = null) => new()
            {
                DraftId = draft.Id,
                DraftVersion = currentVersion,
                Version = source.Version,
                Mode = "selected",
                DecisionNote = "Ручная детализация по соглашению",
                Lines = [new() { Description = "Подготовка документов", Rate = rate }],
                ResultVersion = reviewed,
            };
            var preview = Value(await controller.CalculateTerminationWork(contract.Id, Calculation(), default));
            return Value(await controller.CalculateTerminationWork(contract.Id, Calculation(preview.ResultVersion), default)).DraftVersion!.Value;
        }
    }

    private static T Value<T>(ActionResult<T> result)
        => Assert.IsType<T>(Assert.IsType<OkObjectResult>(result.Result).Value);

    private sealed class ForbiddenPdf : IInvoiceDocumentPdfService
    {
        public Task<byte[]> RenderAsync(string html, CancellationToken ct = default) =>
            throw new InvalidOperationException("A paused draft must not create the reconciliation document.");
    }

    private sealed class CapturingWorkDetailsMail(bool uncertain) : IEmailService
    {
        public int Calls { get; private set; }
        public string? Body { get; private set; }
        public Task<bool> SendOperationalEmailAsync(string toEmail, string subject, string body, CancellationToken cancellationToken)
        {
            Calls++;
            Body = body;
            return uncertain ? Task.FromException<bool>(new InvalidOperationException("Delivery unknown")) : Task.FromResult(true);
        }
        public Task SendRegistrationPendingEmailAsync(string toEmail, string fullName) => Task.CompletedTask;
        public Task SendRegistrationApprovedEmailAsync(string toEmail, string fullName) => Task.CompletedTask;
        public Task SendRegistrationRejectedEmailAsync(string toEmail, string fullName, string? reason) => Task.CompletedTask;
        public Task SendAdminNewRegistrationNotificationAsync(string adminEmail, string newUserFullName, string newUserEmail) => Task.CompletedTask;
        public Task SendEmailWithAttachmentAsync(string toEmail, string subject, string body, string attachmentFileName,
            byte[] attachmentBytes, string attachmentContentType) => Task.CompletedTask;
    }
}
