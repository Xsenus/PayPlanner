using System.Security.Claims;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Invoices;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class ContractTerminationReconciliationEmailTests(PostgreSqlModelTemplate template) : IClassFixture<PostgreSqlModelTemplate>
{
    [Theory]
    [InlineData(false, false)]
    [InlineData(false, true)]
    [InlineData(true, false)]
    [InlineData(true, true)]
    public async Task SendsExactCurrentPdfToConfirmedPartyAndRecordsDeliveryOnce(bool postgres, bool organization)
    {
        await using var fixture = await BankImportProvenanceModelTests.ModelDatabase.CreateFromModelTemplateAsync(postgres, template);
        var db = fixture.Db;
        const int actorId = 501;
        await TerminationEvidenceTestData.EnableCaseAccessAsync(db, actorId);
        var company = new LegalEntity { ShortName = "Фирма для сверки" };
        var client = new Client { Name = "Физическое лицо", IsActive = true, Email = "client@example.test" };
        var entity = new LegalEntity { ShortName = "Контрагент-организация", Email = "company@example.test" };
        db.AddRange(company, client, entity);
        await db.SaveChangesAsync();
        db.Add(new SystemSetting { Key = "legalEntities.mainCompanyId", Value = company.Id.ToString() });
        var contract = new Contract
        {
            Number = "ТЕСТ-ОТПРАВКА-СВЕРКИ",
            Date = new DateTime(2026, 5, 1),
            Status = ContractStatus.Concluded,
            SellerCompanyId = company.Id,
        };
        if (organization) contract.LegalEntityContracts.Add(new() { LegalEntityId = entity.Id });
        else contract.ClientContracts.Add(new() { ClientId = client.Id });
        db.Add(contract);
        await db.SaveChangesAsync();
        var date = new DateOnly(2026, 5, 28);
        var draft = new ContractTerminationProcess
        {
            Id = Guid.NewGuid(),
            Version = Guid.NewGuid(),
            ContractId = contract.Id,
            TerminationDate = date.ToDateTime(TimeOnly.MinValue),
            CreatedAtUtc = DateTime.UnixEpoch,
            UpdatedAtUtc = DateTime.UnixEpoch,
        };
        var invoice = new Payment
        {
            Date = contract.Date,
            DocumentKind = DocumentKind.Invoice,
            Status = PaymentStatus.Pending,
            Type = PaymentType.Income,
            Invoice = new Invoice { Number = "42", Date = contract.Date },
            Account = "42",
            Amount = 120m,
            ContractId = contract.Id,
            SellerCompanyId = company.Id,
            ClientId = organization ? null : client.Id,
            LegalEntityId = organization ? entity.Id : null,
        };
        db.AddRange(draft, invoice);
        await db.SaveChangesAsync();
        var controller = Controller(db, actorId);
        var mail = new RecordingMail();
        var pdf = new ArchivedPdf();
        var first = await Archive();
        var preview = await Preview(first.Id);
        Assert.Equal(organization ? entity.Email : client.Email, preview.Recipient);
        var request = new SendContractTerminationReconciliationEmail(draft.Id, draft.Version, Guid.NewGuid(), preview.Recipient);

        Assert.IsType<NotFoundResult>((await controller.SendTerminationReconciliationEmail(
            contract.Id, first.Id, request with { DraftId = Guid.NewGuid() }, mail, default)).Result);
        Assert.IsType<ConflictObjectResult>((await Send(first.Id, request with { DraftVersion = Guid.NewGuid() })).Result);
        Assert.IsType<ConflictObjectResult>((await Send(first.Id, request with { Recipient = "other@example.test" })).Result);
        if (organization)
        {
            var party = await db.LegalEntities.FindAsync(entity.Id);
            party!.Email = "changed@example.test";
        }
        else
        {
            var party = await db.Clients.FindAsync(client.Id);
            party!.Email = "changed@example.test";
        }
        await db.SaveChangesAsync();
        Assert.IsType<ConflictObjectResult>((await Send(first.Id, request)).Result);
        request = request with { Recipient = (await Preview(first.Id)).Recipient };
        Assert.Empty(await db.ContractTerminationReconciliationEmails.AsNoTracking().ToArrayAsync());

        var role = new Role { Name = "termination-editor" };
        foreach (var section in new[] { RolePermissionCatalog.Contracts, RolePermissionCatalog.Accounts, RolePermissionCatalog.Acts,
                     RolePermissionCatalog.Payments, RolePermissionCatalog.Clients, RolePermissionCatalog.LegalEntities })
            role.Permissions.Add(new() { Section = section, CanView = true, CanEdit = true, ViewScope = DataVisibilityScope.All });
        var employee = new User
        {
            Email = "termination-editor@example.test",
            FullName = "Сотрудник",
            IsActive = true,
            IsApproved = true,
            IsEmployee = true,
            PasswordHash = "test",
            Role = role
        };
        db.Add(employee);
        await db.SaveChangesAsync();
        db.Add(new UserCompanyAccess { UserId = employee.Id, LegalEntityId = company.Id });
        await db.SaveChangesAsync();
        var staff = Controller(db, employee.Id);
        Assert.IsType<ForbidResult>((await staff.GetTerminationReconciliationEmailPreview(contract.Id, first.Id, draft.Id, default)).Result);
        Assert.IsType<ForbidResult>((await staff.SendTerminationReconciliationEmail(contract.Id, first.Id, request, mail, default)).Result);
        Assert.IsType<ForbidResult>((await staff.GetTerminationFinalActEmailPreview(contract.Id, default)).Result);
        Assert.IsType<ForbidResult>((await staff.SendTerminationFinalActEmail(contract.Id,
            new(Guid.NewGuid(), "preview"), pdf, mail, default)).Result);

        await ChangeAmount(150m);
        Assert.IsType<ConflictObjectResult>((await Send(first.Id, request)).Result);
        Assert.Empty(mail.Deliveries);
        var fresh = await Archive();
        Assert.NotEqual(first.Id, fresh.Id);
        var savedBytes = Assert.IsType<FileContentResult>(
            await controller.DownloadTerminationReconciliationVersion(contract.Id, fresh.Id, draft.Id, default)).FileContents;

        mail.Submit = _ => Task.FromResult(false);
        var unavailable = Value(await Send(fresh.Id, request));
        Assert.Equal("Unavailable", unavailable.State);
        Assert.Equal(unavailable, Value(await Send(fresh.Id, request)));
        Assert.Single(mail.Deliveries);
        var retry = await Preview(fresh.Id);
        Assert.Equal(request.AttemptId, retry.PreviousAttemptId);
        Assert.Equal("changed@example.test", retry.Recipient);

        var next = request with { AttemptId = Guid.NewGuid() };
        Assert.IsType<ConflictObjectResult>((await Send(fresh.Id, next)).Result);
        var entered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var complete = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        mail.Submit = token =>
        {
            entered.TrySetResult();
            return complete.Task.WaitAsync(token);
        };
        next = next with { PreviousAttemptId = retry.PreviousAttemptId };
        var sending = Send(fresh.Id, next);
        try
        {
            await entered.Task.WaitAsync(TimeSpan.FromSeconds(15));
            await using PaymentContext other = postgres
                ? new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>().UseNpgsql(db.Database.GetDbConnection()).Options)
                : new PaymentContext(new DbContextOptionsBuilder<PaymentContext>().UseSqlite(db.Database.GetDbConnection()).Options);
            var visiblePending = Value(await Controller(other, actorId)
                .SendTerminationReconciliationEmail(contract.Id, fresh.Id, next with { AttemptId = Guid.NewGuid() }, mail, default));
            Assert.Equal("Sending", visiblePending.State);
            Assert.Equal(2, mail.Deliveries.Count);
        }
        finally
        {
            complete.TrySetResult(true);
        }
        var sent = Value(await sending);
        Assert.Equal("Sent", sent.State);
        Assert.Equal(sent, Value(await Send(fresh.Id, next)));
        Assert.Equal(sent, Value(await Send(fresh.Id, next with { AttemptId = Guid.NewGuid() })));
        Assert.Equal(2, mail.Deliveries.Count);
        Assert.All(mail.Deliveries, delivery =>
        {
            Assert.Equal(retry.Recipient, delivery.Recipient);
            Assert.Equal(savedBytes, delivery.Bytes);
            Assert.Equal("application/pdf", delivery.ContentType);
            Assert.Contains(fresh.Id.ToString("N"), delivery.FileName);
            Assert.Contains("разногласия", delivery.Body);
        });
        Assert.Equal(2, await db.ObjectAuditEvents.CountAsync(item => item.Action == "TERMINATION_ACT_EMAIL_OUTCOME"));
        var versions = Value(await controller.GetTerminationReconciliationVersions(contract.Id, draft.Id, default));
        Assert.Equal(sent, Assert.Single(versions.Items, item => item.Id == fresh.Id).EmailDelivery);
        Assert.Null(Assert.Single(versions.Items, item => item.Id == first.Id).EmailDelivery);

        await ChangeAmount(170m);
        var otherVersion = await Archive();
        mail.Submit = _ => throw new System.Net.Mail.SmtpException("Synthetic delivery outcome is unknown");
        var unknown = request with { AttemptId = Guid.NewGuid() };
        Assert.Equal("Uncertain", Value(await Send(otherVersion.Id, unknown)).State);
        Assert.Equal("Uncertain", Value(await Send(otherVersion.Id, unknown with { AttemptId = Guid.NewGuid() })).State);
        Assert.IsType<ConflictObjectResult>((await controller
            .GetTerminationReconciliationEmailPreview(contract.Id, otherVersion.Id, draft.Id, default)).Result);
        Assert.Equal(3, mail.Deliveries.Count);

        async Task ChangeAmount(decimal amount)
        {
            var current = await db.Payments.FindAsync(invoice.Id);
            current!.Amount = amount;
            await db.SaveChangesAsync();
        }

        async Task<ContractTerminationReconciliationVersionDto> Archive()
        {
            var calculated = Value(await controller.GetTerminationReconciliation(contract.Id, date, default));
            return Value(await controller.SaveTerminationReconciliationVersion(contract.Id,
                new(draft.Id, draft.Version, date, calculated.ReviewVersion, true), pdf, default));
        }

        async Task<ClientReconciliationEmailPreviewDto> Preview(Guid versionId)
            => Value(await controller.GetTerminationReconciliationEmailPreview(contract.Id, versionId, draft.Id, default));

        Task<ActionResult<ClientReconciliationEmailDeliveryDto>> Send(Guid versionId, SendContractTerminationReconciliationEmail input)
            => controller.SendTerminationReconciliationEmail(contract.Id, versionId, input, mail, default);
    }

    private static T Value<T>(ActionResult<T> result)
        => Assert.IsType<T>(Assert.IsType<OkObjectResult>(result.Result).Value);

    private static ContractsController Controller(PaymentContext db, int userId) => new(db, new FormRequirementsService(db))
    {
        ControllerContext = new ControllerContext
        {
            HttpContext = new DefaultHttpContext
            {
                User = new ClaimsPrincipal(new ClaimsIdentity([new Claim(ClaimTypes.NameIdentifier, userId.ToString())], "test")),
            },
        },
    };

    private sealed class ArchivedPdf : IInvoiceDocumentPdfService
    {
        public Task<byte[]> RenderAsync(string html, CancellationToken ct = default)
            => Task.FromResult(System.Text.Encoding.UTF8.GetBytes("%PDF-1.4 " + html));
    }

    internal sealed record Delivery(string Recipient, byte[] Bytes, string ContentType, string FileName, string Body);

    internal sealed class RecordingMail : IEmailService
    {
        public List<Delivery> Deliveries { get; } = [];
        public Func<CancellationToken, Task<bool>> Submit { get; set; } = _ => throw new InvalidOperationException("Unexpected email");

        public Task<bool> SendOperationalAttachmentAsync(string toEmail, string subject, string body, string attachmentFileName,
            byte[] attachmentBytes, string attachmentContentType, CancellationToken cancellationToken)
        {
            Deliveries.Add(new(toEmail, attachmentBytes, attachmentContentType, attachmentFileName, body));
            return Submit(cancellationToken);
        }

        public Task SendRegistrationPendingEmailAsync(string toEmail, string fullName) => throw new NotSupportedException();
        public Task SendRegistrationApprovedEmailAsync(string toEmail, string fullName) => throw new NotSupportedException();
        public Task SendRegistrationRejectedEmailAsync(string toEmail, string fullName, string? reason) => throw new NotSupportedException();
        public Task SendAdminNewRegistrationNotificationAsync(string adminEmail, string newUserFullName, string newUserEmail) => throw new NotSupportedException();

        public Task SendEmailWithAttachmentAsync(string toEmail, string subject, string body,
            string attachmentFileName, byte[] attachmentBytes, string attachmentContentType) => throw new NotSupportedException();
    }
}
