using System.IO.Compression;
using System.Net;
using System.Security.Claims;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Clients;
using PayPlanner.Api.Services.Invoices;
using PayPlanner.Api.Services.Notifications;
using PayPlanner.Api.Services.Storage;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class ContractTerminationReconciliationClosureTests(PostgreSqlModelTemplate template) : IClassFixture<PostgreSqlModelTemplate>
{
    private static async Task<(ContractsController Controller, Contract Contract, DateTime Date, LegalEntity Company, Client Client)>
        SeedServiceActCaseAsync(PaymentContext db, int actorId)
    {
        await TerminationEvidenceTestData.EnableCaseAccessAsync(db, actorId);
        var controller = new ContractsController(db, new FormRequirementsService(db), caseDocumentStorage: TerminationEvidenceTestData.Storage)
        {
            ControllerContext = new ControllerContext
            {
                HttpContext = new DefaultHttpContext
                {
                    User = new ClaimsPrincipal(new ClaimsIdentity([new Claim(ClaimTypes.NameIdentifier, actorId.ToString())], "test")),
                },
            },
        };
        var company = new LegalEntity { ShortName = "Своя компания" };
        var client = new Client { Name = "Клиент по договору", IsActive = true };
        db.AddRange(company, client);
        await db.SaveChangesAsync();
        db.Add(new SystemSetting { Key = "legalEntities.mainCompanyId", Value = company.Id.ToString() });
        var date = new DateTime(2026, 5, 28);
        var contract = new Contract
        {
            Number = "ТЕСТ-ПОДПИСЬ-УСЛУГ",
            Date = date.AddDays(-20),
            Status = ContractStatus.Concluded,
            SellerCompanyId = company.Id,
            ClientContracts = { new() { ClientId = client.Id } },
        };
        db.Add(contract);
        await db.SaveChangesAsync();
        return (controller, contract, date, company, client);
    }

    [Theory]
    [InlineData(false, false, -1, 0)]
    [InlineData(false, false, 0, 0)]
    [InlineData(false, false, 1, 100)]
    [InlineData(false, true, -1, 100)]
    [InlineData(false, true, 0, 100)]
    [InlineData(false, true, 1, 120)]
    [InlineData(true, false, -1, 0)]
    [InlineData(true, false, 0, 0)]
    [InlineData(true, false, 1, 100)]
    [InlineData(true, true, -1, 100)]
    [InlineData(true, true, 0, 100)]
    [InlineData(true, true, 1, 120)]
    public async Task ServiceActSignatureUsesCancellationDayForOriginalAndAcceptedCorrection(
        bool postgres, bool correction, int cancelledDaysAfterTermination, int expectedBalance)
    {
        await using var fixture = await BankImportProvenanceModelTests.ModelDatabase.CreateFromModelTemplateAsync(postgres, template);
        var db = fixture.Db;
        const int actorId = 501;
        var (controller, contract, date, company, client) = await SeedServiceActCaseAsync(db, actorId);
        // An afternoon cancellation is already effective on the same calendar day.
        var cancelledAt = date.AddDays(cancelledDaysAfterTermination).AddHours(15);
        var original = new Act
        {
            Number = "АКТ-1",
            Date = date.AddDays(-8),
            Amount = 100m,
            ClientId = client.Id,
            SellerCompanyId = company.Id,
            SentForSigningAt = date.AddDays(-7),
            Status = correction ? ActStatus.Signed : ActStatus.Terminated,
            WorkflowStatus = correction ? ActWorkflowStatus.Signed : ActWorkflowStatus.Cancelled,
            SignedAt = correction ? date.AddDays(-6) : null,
            CancelledAt = correction ? null : cancelledAt,
            ContractActs = { new() { ContractId = contract.Id } },
        };
        db.Add(original);
        await db.SaveChangesAsync();
        if (correction)
        {
            // Cancelling the unsigned replacement restores its signed original.
            var replacement = new Act
            {
                Number = "АКТ-1/1",
                OriginalActId = original.Id,
                Date = date.AddDays(-4),
                Amount = 120m,
                ClientId = client.Id,
                SellerCompanyId = company.Id,
                Status = ActStatus.Terminated,
                WorkflowStatus = ActWorkflowStatus.Cancelled,
                CancelledAt = cancelledAt,
            };
            db.Add(replacement);
            await db.SaveChangesAsync();
            db.Add(new ObjectAuditEvent
            {
                ObjectType = "act",
                ObjectId = replacement.Id,
                Action = "CorrectionApproved",
                CreatedAt = date.AddDays(-3),
                ActorUserId = actorId,
            });
        }

        var confirmation = await TerminationEvidenceTestData.AddDocumentAsync(db, contract.Id);
        var request = new TerminateContractRequest
        {
            TerminationDate = date,
            Terms = "Условия расторжения согласованы",
            ExpectedVersion = Value(await controller.GetTerminationCheck(contract.Id, default)).Version,
            ConfirmationDocumentId = confirmation.Id,
        };
        var day = DateOnly.FromDateTime(date);
        Assert.Equal((decimal)expectedBalance, Value(await controller.GetTerminationReconciliation(contract.Id, day, default)).Balance);
        await TerminationEvidenceTestData.PrepareSignedTerminationActAsync(db, controller, contract.Id, request);
        var readiness = await controller.GetTerminationReconciliationReadiness(
            contract.Id, request.DraftId!.Value, request.DraftVersion!.Value, day, default);
        var closure = await controller.Terminate(contract.Id, request, default);
        if (cancelledDaysAfterTermination > 0)
        {
            Assert.Contains("подпись клиента", Assert.IsType<ConflictObjectResult>(readiness.Result).Value!.ToString());
            Assert.Contains("подпись клиента", Assert.IsType<ConflictObjectResult>(closure.Result).Value!.ToString());
            Assert.Equal(ContractStatus.Concluded, (await db.Contracts.AsNoTracking().SingleAsync()).Status);
            Assert.Null((await db.ContractTerminationProcesses.AsNoTracking().SingleAsync()).CompletedAtUtc);
        }
        else
        {
            Assert.Equal(request.ReconciliationVersionId, Value(readiness).VersionId);
            Assert.Equal(ContractStatus.Terminated, Value(closure).Status);
        }
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(true, false)]
    [InlineData(false, true)]
    [InlineData(true, true)]
    public async Task ServiceActSignatureUsesTheEffectiveVersionEvenWithoutWorkReview(bool postgres, bool disableRule)
    {
        await using var fixture = await BankImportProvenanceModelTests.ModelDatabase.CreateFromModelTemplateAsync(postgres, template);
        var db = fixture.Db;
        const int actorId = 501;
        var (controller, contract, date, company, client) = await SeedServiceActCaseAsync(db, actorId);
        var original = new Act
        {
            Number = "ОРИГИНАЛ-1",
            Date = date.AddDays(-7),
            Amount = 100m,
            ClientId = client.Id,
            SellerCompanyId = company.Id,
            WorkflowStatus = ActWorkflowStatus.RequiresClientSignature,
            ContractActs = { new() { ContractId = contract.Id } },
        };
        db.Add(original);
        await db.SaveChangesAsync();
        var correction = new Act
        {
            Number = "КОРРЕКТИРОВКА-1",
            OriginalActId = original.Id,
            Date = date.AddDays(-3),
            Amount = 120m,
            ClientId = client.Id,
            SellerCompanyId = company.Id,
            WorkflowStatus = ActWorkflowStatus.Approved,
        };
        db.AddRange(correction,
            new Act { Number = "ЧУЖОЙ-1", Date = date, Amount = 20m, ClientId = client.Id, SellerCompanyId = company.Id },
            new Act
            {
                Number = "ПОЗЖЕ-1",
                Date = date.AddDays(1),
                Amount = 20m,
                ClientId = client.Id,
                SellerCompanyId = company.Id,
                ContractActs = { new() { ContractId = contract.Id } }
            },
            new Act
            {
                Number = "ЧЕРНОВИК-КОРРЕКТИРОВКИ",
                Date = date,
                Amount = 50m,
                ClientId = client.Id,
                SellerCompanyId = company.Id,
                OriginalActId = original.Id
            });
        await db.SaveChangesAsync();
        db.Add(new ObjectAuditEvent
        {
            ObjectType = "act",
            ObjectId = correction.Id,
            Action = "CorrectionApproved",
            CreatedAt = date.AddDays(-2),
            ActorUserId = actorId,
        });
        var confirmation = await TerminationEvidenceTestData.AddDocumentAsync(db, contract.Id);
        var request = new TerminateContractRequest
        {
            TerminationDate = date,
            Terms = "Условия расторжения согласованы",
            ExpectedVersion = Value(await controller.GetTerminationCheck(contract.Id, default)).Version,
            ConfirmationDocumentId = confirmation.Id,
        };
        await TerminationEvidenceTestData.PrepareSignedTerminationActAsync(db, controller, contract.Id, request);
        Assert.Null((await db.ContractTerminationProcesses.AsNoTracking().SingleAsync()).WorkReviewJson);
        Assert.True(Value(await controller.GetRulesSettings(default)).RequireSignedServiceActsOnTermination);
        await AssertBlocked();
        if (disableRule)
        {
            Assert.False(Value(await controller.UpsertRulesSettings(
                new() { RequireSignedServiceActsOnTermination = false }, default)).RequireSignedServiceActsOnTermination);
            // A client that only knows the numbering options cannot reset the signature rule.
            Assert.False(Value(await controller.UpsertRulesSettings(
                new() { AllowManualNumberEdit = false }, default)).RequireSignedServiceActsOnTermination);
            Assert.Equal(request.ReconciliationVersionId, Value(await Readiness()).VersionId);
            request.ConfirmationDocumentId = null;
            Assert.IsType<BadRequestObjectResult>((await Close()).Result);
            request.ConfirmationDocumentId = confirmation.Id;
        }
        else
        {
            await db.Acts.Where(item => item.Id == correction.Id).ExecuteUpdateAsync(update => update
                .SetProperty(item => item.Status, ActStatus.Signed).SetProperty(item => item.WorkflowStatus, ActWorkflowStatus.Signed));
        }

        Assert.Equal(request.ReconciliationVersionId, Value(await Readiness()).VersionId);
        Assert.Equal(ContractStatus.Terminated, Value(await Close()).Status);
        Assert.True(Value(await controller.UpsertRulesSettings(
            new() { RequireSignedServiceActsOnTermination = true }, default)).RequireSignedServiceActsOnTermination);
        Assert.Equal(ContractStatus.Terminated, (await db.Contracts.AsNoTracking().SingleAsync()).Status);
        Assert.Single(await db.ObjectAuditEvents.Where(item => item.Action == "TERMINATION_CLOSED_WITH_ACT").ToListAsync());

        Task<ActionResult<ContractTerminationReconciliationReadinessDto>> Readiness()
            => controller.GetTerminationReconciliationReadiness(contract.Id, request.DraftId!.Value, request.DraftVersion!.Value,
                DateOnly.FromDateTime(date), default);
        Task<ActionResult<ContractDto>> Close() => controller.Terminate(contract.Id, request, default);
        async Task AssertBlocked()
        {
            var blocked = Assert.IsType<ConflictObjectResult>((await Readiness()).Result);
            Assert.Contains("подпись клиента", blocked.Value!.ToString());
            Assert.DoesNotContain(original.Number, blocked.Value!.ToString());
            Assert.DoesNotContain(correction.Number, blocked.Value!.ToString());
            Assert.Equal(blocked.Value.ToString(), Assert.IsType<ConflictObjectResult>((await Close()).Result).Value!.ToString());
            Assert.Null((await db.ContractTerminationProcesses.AsNoTracking().SingleAsync()).CompletedAtUtc);
            Assert.Equal(ContractStatus.Concluded, (await db.Contracts.AsNoTracking().SingleAsync()).Status);
            Assert.False(await db.ObjectAuditEvents.AnyAsync(item => item.Action == "TERMINATION_CLOSED_WITH_ACT"));
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task SilenceRequiresAnOverdueSentActManagerApprovalAndSeparateTerminationConfirmation(bool postgres)
    {
        await using var fixture = await BankImportProvenanceModelTests.ModelDatabase.CreateFromModelTemplateAsync(postgres, template);
        var db = fixture.Db;
        const int managerId = 501;
        await TerminationEvidenceTestData.EnableCaseAccessAsync(db, managerId);
        var company = new LegalEntity { ShortName = "Фирма для сверки без ответа" };
        var client = new Client { Name = "Клиент без ответа по акту", IsActive = true };
        db.AddRange(company, client);
        await db.SaveChangesAsync();
        db.Add(new SystemSetting { Key = "legalEntities.mainCompanyId", Value = company.Id.ToString() });
        var contract = new Contract
        {
            Number = "ТЕСТ-АКТ-БЕЗ-ОТВЕТА",
            Date = new DateTime(2026, 5, 1),
            Status = ContractStatus.Concluded,
            SellerCompanyId = company.Id,
            ClientContracts = { new() { ClientId = client.Id } },
        };
        db.Add(contract);
        await db.SaveChangesAsync();

        var confirmation = await TerminationEvidenceTestData.AddDocumentAsync(db, contract.Id);
        confirmation.ClientCase.ClientId = client.Id;
        var correspondence = new ClientCaseDocument
        {
            ClientCaseId = confirmation.ClientCaseId,
            DocumentType = "Переписка по акту сверки",
            Status = "Получен",
            OriginalFileName = "correspondence.pdf",
            StoredFileName = "correspondence.pdf",
            StoragePath = "synthetic/present.pdf",
            DocumentKey = "manual:synthetic-correspondence",
            ContentType = "application/pdf",
            Version = 2,
            SizeBytes = 110,
        };
        db.Add(correspondence);
        var staffRole = new Role { Name = "case-clerk" };
        foreach (var section in new[] { RolePermissionCatalog.Contracts, RolePermissionCatalog.Accounts, RolePermissionCatalog.Acts,
                     RolePermissionCatalog.Payments, RolePermissionCatalog.Clients, RolePermissionCatalog.LegalEntities, RolePermissionCatalog.Cases })
            staffRole.Permissions.Add(new() { Section = section, CanView = true, CanEdit = true, ViewScope = DataVisibilityScope.All });
        const int staffId = 503;
        db.Add(new User
        {
            Id = staffId,
            FullName = "Сотрудник без права согласования",
            Email = "clerk@example.test",
            Role = staffRole,
            PasswordHash = "synthetic",
            IsEmployee = true,
            IsActive = true,
            IsApproved = true,
        });
        db.Add(new UserCompanyAccess { UserId = staffId, LegalEntityId = company.Id });
        await db.SaveChangesAsync();
        var controller = Controller(managerId);
        var date = new DateTime(2026, 5, 28);
        var invoice = new Invoice { Number = "СЧЁТ-ДЛЯ-СТОРНО", Date = new DateTime(2026, 5, 5) };
        var invoiceHead = new Payment
        {
            Invoice = invoice,
            ContractId = contract.Id,
            ClientId = client.Id,
            Date = invoice.Date,
            Amount = 100m,
            SellerCompanyId = company.Id,
            Type = PaymentType.Income,
            DocumentKind = DocumentKind.Invoice,
            Status = PaymentStatus.Pending,
        };
        var started = new ContractTerminationProcess
        {
            Id = Guid.NewGuid(),
            ContractId = contract.Id,
            Version = Guid.NewGuid(),
            TerminationDate = date,
            ConfirmationDocumentId = confirmation.Id,
            ConfirmationDocumentVersion = confirmation.Version,
            ConfirmationCaseId = confirmation.ClientCaseId,
            CreatedAtUtc = DateTime.UtcNow,
            UpdatedAtUtc = DateTime.UtcNow,
        };
        db.AddRange(invoiceHead, started);
        await db.SaveChangesAsync();
        db.InvoiceAccrualReversals.Add(new InvoiceAccrualReversal
        {
            Id = Guid.NewGuid(),
            InvoiceId = invoice.Id,
            InvoicePaymentId = invoiceHead.Id,
            TerminationProcessId = started.Id,
            BasisDocumentId = confirmation.Id,
            BasisDocumentVersion = confirmation.Version,
            EffectiveDate = date,
            Reason = "Услуги не оказаны",
            ActorUserId = managerId,
            PostedAtUtc = DateTime.UtcNow,
            Lines = { new InvoiceAccrualReversalLine { SourcePaymentId = invoiceHead.Id, OriginalAccrualMinor = 10000, AdjustmentMinor = -10000 } },
        });
        await db.SaveChangesAsync();
        var request = new TerminateContractRequest
        {
            TerminationDate = date,
            Terms = "Условия закрытия",
            ExpectedVersion = Value(await controller.GetTerminationCheck(contract.Id, default)).Version,
            ConfirmationDocumentId = confirmation.Id,
        };
        Value(await controller.SaveTerminationDraft(contract.Id, new SaveContractTerminationDraftRequest
        {
            DraftId = started.Id,
            DraftVersion = started.Version,
            TerminationDate = date,
            Terms = request.Terms,
            ReviewedVersion = request.ExpectedVersion,
            ConfirmationDocumentId = confirmation.Id,
        }, default));
        await TerminationEvidenceTestData.PrepareSignedTerminationActAsync(db, controller, contract.Id, request, sign: false);
        var versionId = request.ReconciliationVersionId!.Value;
        var draftId = request.DraftId!.Value;
        var input = new ApproveContractTerminationReconciliationSignatureException(draftId, request.DraftVersion!.Value,
            correspondence.ClientCaseId, correspondence.Id, correspondence.Version, true);
        var notice = new ContractTerminationReconciliationEmail
        {
            VersionId = versionId,
            AttemptId = Guid.NewGuid(),
            State = ContractTerminationReconciliationEmail.Sent,
            Recipient = "client@example.test",
            RequestedByUserId = managerId,
            RequestedAtUtc = DateTime.UtcNow.AddDays(-20),
            CheckedAtUtc = DateTime.UtcNow.AddDays(-13),
        };
        db.Add(notice);
        await db.SaveChangesAsync();
        Assert.False(Value(await ReadStatus(controller)).CanApprove);
        Assert.IsType<ConflictObjectResult>((await Approve(controller, input)).Result);
        Assert.Empty(await db.ContractTerminationReconciliationSignatureExceptions.AsNoTracking().ToListAsync());

        notice = await db.ContractTerminationReconciliationEmails.SingleAsync(item => item.VersionId == versionId);
        notice.CheckedAtUtc = DateTime.UtcNow.AddDays(-15);
        await db.SaveChangesAsync();
        Assert.True(Value(await ReadStatus(controller)).CanApprove);
        var staff = Controller(staffId);
        Assert.False(Value(await ReadStatus(staff)).CanApprove);
        Assert.IsType<ForbidResult>((await Approve(staff, input)).Result);
        Assert.IsType<BadRequestObjectResult>((await Approve(controller, input with { ConfirmedNoReply = false })).Result);
        Assert.IsType<ConflictObjectResult>((await Approve(controller, input with { DocumentVersion = 1 })).Result);
        Assert.True((await TerminationReconciliationSignatureTasks.SyncAsync(db, DateTime.UtcNow, null, default)).Changed);
        var packageStorage = new PackageStorage(new Dictionary<long, long>
        {
            [confirmation.Id] = confirmation.SizeBytes,
            [correspondence.Id] = correspondence.SizeBytes,
        });
        var package = new ContractsController(db, new FormRequirementsService(db), new PackagePdf(), productStorageReader: packageStorage)
        {
            ControllerContext = controller.ControllerContext,
        };
        Assert.IsType<ConflictObjectResult>(await package.DownloadTerminationPackage(contract.Id, default, draftId, request.DraftVersion));

        var approval = Value(await Approve(controller, input));
        Assert.NotNull(approval.ApprovalId);
        Assert.Equal(correspondence.Id, approval.Correspondence!.Id);
        Assert.Equal(approval.ApprovalId, Value(await Approve(controller, input)).ApprovalId);
        Assert.Equal(approval.ApprovalId, Value(await ReadStatus(controller)).ApprovalId);
        var readiness = Value(await controller.GetTerminationReconciliationReadiness(contract.Id, draftId, request.DraftVersion.Value,
            DateOnly.FromDateTime(request.TerminationDate), default));
        Assert.Equal(versionId, readiness.VersionId);
        Assert.Equal(approval.ApprovalId, readiness.SignatureExceptionId);
        var draftDownload = Assert.IsType<FileContentResult>(await package.DownloadTerminationPackage(contract.Id, default, draftId, request.DraftVersion));
        Assert.EndsWith("-draft.zip", draftDownload.FileDownloadName);
        using (var zip = ReadPackage(draftDownload))
            Assert.Contains("Проект соглашения", await ReadPackagePart(zip, "01-Проект-соглашения.pdf"));
        Assert.False(await db.ContractTerminationProcesses.AnyAsync(item => item.Id == draftId && item.CompletedAtUtc != null));
        Assert.IsType<ConflictObjectResult>(await package.DownloadTerminationPackage(contract.Id, default, draftId, Guid.NewGuid()));

        Assert.IsType<ConflictObjectResult>((await Close()).Result);
        request.SignatureExceptionId = Guid.NewGuid();
        Assert.IsType<ConflictObjectResult>((await Close()).Result);
        request.SignatureExceptionId = approval.ApprovalId;
        request.ConfirmationDocumentId = null;
        Assert.IsType<BadRequestObjectResult>((await Close()).Result);
        request.ConfirmationDocumentId = confirmation.Id;
        correspondence = (await db.ClientCaseDocuments.FindAsync(correspondence.Id))!;
        correspondence.StoragePath = "synthetic/missing.pdf";
        await db.SaveChangesAsync();
        Assert.IsType<ConflictObjectResult>((await Close()).Result);
        correspondence = (await db.ClientCaseDocuments.FindAsync(correspondence.Id))!;
        correspondence.StoragePath = "synthetic/present.pdf";
        await db.SaveChangesAsync();
        // The manager's exception concerns only the reconciliation. A newly linked unsigned
        // service act does not affect the balance or the fingerprint of that reconciliation.
        var unsigned = new Act
        {
            Number = "АКТ-БЕЗ-ПОДПИСИ",
            Date = date,
            Amount = 100m,
            InvoiceId = invoiceHead.Id,
            ClientId = client.Id,
            SellerCompanyId = company.Id,
            WorkflowStatus = ActWorkflowStatus.RequiresClientSignature,
        };
        db.Add(unsigned);
        await db.SaveChangesAsync();
        var refusal = Assert.IsType<ConflictObjectResult>((await controller.GetTerminationReconciliationReadiness(
            contract.Id, draftId, request.DraftVersion.Value, DateOnly.FromDateTime(date), default)).Result);
        Assert.Contains("подпись клиента", refusal.Value!.ToString());
        Assert.Equal(refusal.Value.ToString(), Assert.IsType<ConflictObjectResult>((await Close()).Result).Value!.ToString());
        Assert.False(await db.ObjectAuditEvents.AnyAsync(item => item.Action == "TERM_CLOSED_SIGNATURE_EXCEPTION"));
        await db.Acts.Where(item => item.Id == unsigned.Id).ExecuteUpdateAsync(update => update
            .SetProperty(item => item.Status, ActStatus.Terminated).SetProperty(item => item.WorkflowStatus, ActWorkflowStatus.Cancelled)
            .SetProperty(item => item.CancelledAt, date));
        Assert.Equal(ContractStatus.Terminated, Value(await Close()).Status);
        var archivedApproval = Value(await ReadStatus(controller));
        Assert.False(archivedApproval.CanApprove);
        Assert.Equal(approval.ApprovalId, archivedApproval.ApprovalId);
        Assert.Equal(correspondence.Id, archivedApproval.Correspondence!.Id);
        var packageResult = Assert.IsType<FileContentResult>(await package.DownloadTerminationPackage(contract.Id, default));
        using (var zip = ReadPackage(packageResult))
        {
            Assert.NotNull(zip.GetEntry("03-Переписка-по-акту.pdf"));
            Assert.Null(zip.GetEntry("03-Подписанный-акт-сверки.pdf"));
            Assert.Equal(5, zip.Entries.Count);
            var register = WebUtility.HtmlDecode(await ReadPackagePart(zip, "05-Реестр-сторно-и-корректировок.pdf"));
            Assert.Contains("СЧЁТ-ДЛЯ-СТОРНО", register);
            Assert.Contains("-100,00", register);
            Assert.Contains("Услуги не оказаны", register);
        }
        Assert.IsType<ForbidResult>(await new ContractsController(db, new FormRequirementsService(db), new PackagePdf())
        {
            ControllerContext = staff.ControllerContext,
        }.DownloadTerminationPackage(contract.Id, default));

        var caseHistory = await db.ClientCases.Where(item => item.Id == correspondence.ClientCaseId).Select(item => item.EventHistory).SingleAsync();
        Assert.Contains("Акт сверки не подписан по вине клиента", caseHistory);
        var audit = await db.ObjectAuditEvents.AsNoTracking().SingleAsync(item => item.Action == "TERM_CLOSED_SIGNATURE_EXCEPTION");
        using var metadata = JsonDocument.Parse(audit.MetadataJson!);
        Assert.Equal(approval.ApprovalId, metadata.RootElement.GetProperty("SignatureExceptionId").GetGuid());
        Assert.Equal(correspondence.Id, metadata.RootElement.GetProperty("DocumentId").GetInt32());
        var delivery = await db.ContractTerminationReconciliationEmails.AsNoTracking().Include(item => item.SignatureTask)
            .SingleAsync(item => item.VersionId == versionId);
        Assert.Equal("done", delivery.SignatureTask?.Status);
        Assert.Contains("по решению руководителя", delivery.SignatureTask?.Result);
        Assert.Empty(await db.ContractTerminationReconciliationSignatures.AsNoTracking().ToListAsync());

        Task<ActionResult<ContractDto>> Close() => controller.Terminate(contract.Id, request, default);
        Task<ActionResult<ContractTerminationReconciliationSignatureExceptionDto>> ReadStatus(ContractsController actor)
            => actor.GetTerminationReconciliationSignatureException(contract.Id, versionId, draftId, default);
        Task<ActionResult<ContractTerminationReconciliationSignatureExceptionDto>> Approve(ContractsController actor,
            ApproveContractTerminationReconciliationSignatureException application)
            => actor.ApproveTerminationReconciliationSignatureException(contract.Id, versionId, application, default);
        ContractsController Controller(int userId) => new(db, new FormRequirementsService(db), caseDocumentStorage: TerminationEvidenceTestData.Storage)
        {
            ControllerContext = new ControllerContext
            {
                HttpContext = new DefaultHttpContext
                {
                    User = new ClaimsPrincipal(new ClaimsIdentity([new Claim(ClaimTypes.NameIdentifier, userId.ToString())], "test")),
                }
            },
        };
    }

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
            || item.Action == "TERMINATION_ACT_DISPUTE_RESOLVED" || item.Action == "TERM_ACT_DISPUTE_ESCALATED"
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

        var archiveStorage = new PackageStorage(new Dictionary<long, long>
        {
            [confirmation.Id] = confirmation.SizeBytes,
            [proof.SignedDocumentId] = signedFile.SizeBytes,
        });
        var package = new ContractsController(db, new FormRequirementsService(db), new PackagePdf(), productStorageReader: archiveStorage)
        {
            ControllerContext = controller.ControllerContext,
        };
        var download = Assert.IsType<FileContentResult>(await package.DownloadTerminationPackage(contract.Id, default));
        Assert.Equal("application/zip", download.ContentType);
        Assert.EndsWith(".zip", download.FileDownloadName);
        using (var zip = ReadPackage(download))
        {
            Assert.Equal(6, zip.Entries.Count);
            Assert.Contains(contract.Number, await ReadPackagePart(zip, "01-Соглашение.pdf"));
            Assert.Contains("%PDF-1.7 synthetic reconciliation", await ReadPackagePart(zip, "02-Акт-сверки.pdf"));
            Assert.Contains("signed-reconciliation.pdf", await ReadPackagePart(zip, "03-Подписанный-акт-сверки.pdf"));
            Assert.Contains("confirmation.pdf", await ReadPackagePart(zip, "04-Письменное-подтверждение.pdf"));
            Assert.Contains("Реестр сторно и корректировок", await ReadPackagePart(zip, "05-Реестр-сторно-и-корректировок.pdf"));
            Assert.Contains(act.Number, await ReadPackagePart(zip, $"Акты/Акт-{act.Id}.pdf"));
        }
        archiveStorage.MissingId = proof.SignedDocumentId;
        Assert.Equal(StatusCodes.Status503ServiceUnavailable,
            Assert.IsType<ObjectResult>(await package.DownloadTerminationPackage(contract.Id, default)).StatusCode);
        archiveStorage.MissingId = null;
        var changedAct = await db.Acts.FindAsync(act.Id);
        changedAct!.Amount = 176m;
        await db.SaveChangesAsync();
        Assert.IsType<ConflictObjectResult>(await package.DownloadTerminationPackage(contract.Id, default));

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
            Assert.IsType<ConflictObjectResult>(await controller.DownloadTerminationPackage(contract.Id, default, request.DraftId, request.DraftVersion));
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

    private static ZipArchive ReadPackage(FileContentResult file)
        => new(new MemoryStream(file.FileContents), ZipArchiveMode.Read);

    private static async Task<string> ReadPackagePart(ZipArchive archive, string name)
    {
        using var reader = new StreamReader(Assert.IsType<ZipArchiveEntry>(archive.GetEntry(name)).Open());
        return await reader.ReadToEndAsync();
    }

    private sealed class PackagePdf : IInvoiceDocumentPdfService
    {
        public Task<byte[]> RenderAsync(string html, CancellationToken ct = default)
            => Task.FromResult(Encoding.UTF8.GetBytes(html));
    }

    internal sealed class PackageStorage(IReadOnlyDictionary<long, long> sizes) : IProductStorageReader
    {
        public long? MissingId { get; set; }

        public Task<ProductStorageReadResult> OpenReadAsync(string source, long fileId, string logicalName,
            string contentType, CancellationToken cancellationToken)
        {
            Assert.Equal(LegacyStorageSources.CaseDocuments, source);
            if (fileId == MissingId || !sizes.TryGetValue(fileId, out var size))
                return Task.FromResult(new ProductStorageReadResult(ProductStorageReadStatus.Unavailable));
            var content = new byte[size];
            Encoding.UTF8.GetBytes(logicalName).CopyTo(content, 0);
            var file = new StorageObjectReadResult(Guid.NewGuid(), 1, contentType, logicalName, size, new MemoryStream(content), "fixture");
            return Task.FromResult(new ProductStorageReadResult(ProductStorageReadStatus.Available, file));
        }
    }
}
