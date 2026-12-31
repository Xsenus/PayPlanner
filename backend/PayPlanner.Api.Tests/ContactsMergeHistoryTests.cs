using System.Security.Claims;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Companies;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class ContactsMergeHistoryTests
{
    private const int Actor = 7, Primary = 11, Duplicate = 22, PaymentId = 33;
    private static readonly DateTime Stamp = new(2025, 1, 2, 0, 0, 0, DateTimeKind.Utc);
    private static readonly string Digest = new('A', 64);

    [Theory]
    [InlineData(false, false)]
    [InlineData(false, true)]
    [InlineData(true, false)]
    [InlineData(true, true)]
    public async Task CommittedCreditAfterPreviewPreventsMovingThePayment(bool legal, bool quick)
    {
        await using var db = Context();
        var (controller, request) = await SeedAsync(db, legal, quick);
        var before = await PreviewAsync(controller, request);
        Assert.True(before.CanMerge);
        Assert.True(before.AffectedLinks > 0);

        db.BalanceApplicationReceipts.Add(new BalanceApplicationReceipt
        {
            ActorUserId = Actor,
            RequestId = Guid.NewGuid(),
            PaymentId = PaymentId,
            ClientId = legal ? null : Duplicate,
            LegalEntityId = legal ? Duplicate : null,
            State = BalanceApplicationState.Committed,
            AppliedAmount = 50m,
            CommandSha256 = Digest,
        });
        await db.SaveChangesAsync();

        await AssertBlockedAsync(db, controller, request);
        var receipt = await db.BalanceApplicationReceipts.SingleAsync();
        Assert.Equal(Duplicate, legal ? receipt.LegalEntityId : receipt.ClientId);
        Assert.Equal(Digest, receipt.CommandSha256);
        Assert.Equal(50m, receipt.AppliedAmount);
    }

    [Theory]
    [InlineData("tax")]
    [InlineData("close")]
    [InlineData("ledger")]
    [InlineData("contract")]
    [InlineData("invoice")]
    [InlineData("act")]
    public async Task CompanyHistoryCannotMoveToAnotherLedgerOrLoseItsLiveSeller(string kind)
    {
        await using var db = Context();
        var (controller, request) = await SeedAsync(db, legal: true);
        object row = kind switch
        {
            "tax" => new TaxRegisterEntry { LegalEntityId = Duplicate, Amount = 100m, OperationDate = Stamp, CreatedByUserId = Actor },
            "close" => new TaxRegisterYearClose { LegalEntityId = Duplicate, Year = Stamp.Year, ClosedByUserId = Actor, DataHash = Digest },
            "ledger" => new ClientBalanceTransaction
            {
                SellerCompanyId = Duplicate,
                ClientId = Primary,
                Amount = 100m,
                Type = ClientBalanceTransactionType.LateReceiptCredit,
                Direction = ClientBalanceDirection.Credit,
            },
            "contract" => new Contract { SellerCompanyId = Duplicate, Number = "SYN-C", Date = Stamp },
            "invoice" => new Payment { SellerCompanyId = Duplicate, Date = Stamp, Amount = 100m, DocumentKind = DocumentKind.Invoice },
            "act" => new Act { SellerCompanyId = Duplicate, Number = "SYN-A", Date = Stamp, Amount = 100m },
            _ => throw new ArgumentOutOfRangeException(nameof(kind))
        };
        db.Add(row);
        await db.SaveChangesAsync();

        await AssertBlockedAsync(db, controller, request);
        if (kind == "ledger") Assert.Equal(Duplicate, (await db.ClientBalanceTransactions.SingleAsync()).SellerCompanyId);
    }

    [Fact]
    public async Task ReconciliationArchiveStillNeedsItsOriginalClient()
    {
        await using var db = Context();
        var (controller, request) = await SeedAsync(db, legal: false);
        var receipt = new MoneyOperation
        {
            Source = MoneyOperationSource.Bank,
            Direction = MoneyOperationDirection.Income,
            Amount = 100m,
            Date = Stamp,
            LateInvoiceReceipt = new BankLateInvoiceReceipt(),
        };
        var refund = new MoneyOperation
        {
            Source = MoneyOperationSource.Bank,
            Direction = MoneyOperationDirection.Expense,
            Amount = 100m,
            Date = Stamp.AddDays(1),
        };
        var contract = new Contract { Number = "SYN-R", Date = Stamp };
        db.AddRange(receipt, refund, contract);
        await db.SaveChangesAsync();
        db.ClientReconciliationVersions.Add(new ClientReconciliationVersion
        {
            Id = Guid.NewGuid(),
            ClientId = Duplicate,
            CompanyId = Primary,
            ContractId = contract.Id,
            ReceiptId = receipt.Id,
            RefundId = refund.Id,
            PreparedByUserId = Actor,
            PreparedAtUtc = Stamp.AddDays(2),
            PeriodFrom = DateOnly.FromDateTime(Stamp),
            PeriodTo = DateOnly.FromDateTime(Stamp.AddDays(1)),
            ContentSha256 = Digest,
            Pdf = [1],
        });
        await db.SaveChangesAsync();

        await AssertBlockedAsync(db, controller, request);
        Assert.Equal(Duplicate, (await db.ClientReconciliationVersions.SingleAsync()).ClientId);
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(true, false)]
    [InlineData(false, true)]
    [InlineData(true, true)]
    public async Task TerminationEvidenceNeedsTheOriginalParty(bool legal, bool signed)
    {
        await using var db = Context();
        var (controller, request) = await SeedAsync(db, legal, quick: true);
        var contract = new Contract { Number = "SYN-T", Date = Stamp };
        db.Contracts.Add(contract);
        await db.SaveChangesAsync();
        var process = new ContractTerminationProcess { Id = Guid.NewGuid(), ContractId = contract.Id, Version = Guid.NewGuid() };
        db.ContractTerminationProcesses.Add(process);
        int? clientId = legal ? null : Duplicate;
        int? legalId = legal ? Duplicate : null;
        if (signed)
        {
            var proof = new ClientCaseDocument
            {
                ClientCase = new ClientCase { Title = "Синтетическое дело", ClientId = clientId, LegalEntityId = legalId },
                DocumentKey = "manual:synthetic",
                DocumentType = "Акт",
                Status = "Получен",
                OriginalFileName = "synthetic.pdf",
                StoredFileName = "synthetic.pdf",
                StoragePath = "synthetic/proof.pdf",
            };
            db.Add(proof);
            await db.SaveChangesAsync();
            db.ContractTerminationFinalActSignatures.Add(new ContractTerminationFinalActSignature
            {
                ProcessId = process.Id,
                ClientId = clientId,
                LegalEntityId = legalId,
                CompanyId = Primary,
                CaseId = proof.ClientCaseId,
                SignedDocumentId = proof.Id,
                SignedDocumentVersion = proof.Version,
                ContentSha256 = Digest,
                RecordedAtUtc = Stamp,
                RecordedByUserId = Actor,
            });
        }
        else
        {
            db.ContractTerminationReconciliationVersions.Add(new ContractTerminationReconciliationVersion
            {
                Id = Guid.NewGuid(),
                ProcessId = process.Id,
                ClientId = clientId,
                LegalEntityId = legalId,
                CompanyId = Primary,
                ContentSha256 = Digest,
                Pdf = [1],
                SnapshotJson = "{}",
                PeriodFrom = DateOnly.FromDateTime(Stamp),
                PeriodTo = DateOnly.FromDateTime(Stamp),
                PreparedAtUtc = Stamp,
                PreparedByUserId = Actor,
            });
        }
        await db.SaveChangesAsync();

        await AssertBlockedAsync(db, controller, request);
    }

    [Fact]
    public async Task FrozenSellerAndCancelledReceiptAllowMovingOrdinaryCounterpartyLinks()
    {
        await using var db = Context();
        var (controller, request) = await SeedAsync(db, legal: true);
        var seller = await db.LegalEntities.SingleAsync(x => x.Id == Duplicate);
        var image = new CompanyBrandImageVersion
        {
            LegalEntityId = Duplicate,
            Kind = CompanyBrandImageKinds.Logo,
            Sha256 = Digest,
            DataUrl = "data:image/png;base64,AA==",
        };
        db.CompanyBrandImageVersions.Add(image);
        await db.SaveChangesAsync();
        var snapshot = SellerLegalEntityComposer.ToSnapshotJson(seller, logoVersionId: image.Id, imagesFrozen: true);
        db.AddRange(
            new Contract { SellerCompanyId = Duplicate, SellerSnapshotJson = snapshot, Date = Stamp, Number = "SYN-F" },
            new ClientBalanceTransaction { LegalEntityId = Duplicate, Amount = 100m },
            new BalanceApplicationReceipt
            {
                RequestId = Guid.NewGuid(),
                ActorUserId = Actor,
                PaymentId = PaymentId,
                LegalEntityId = Duplicate,
                State = BalanceApplicationState.Cancelled,
            },
            new TaxRegisterEntry { LegalEntityId = Primary, Amount = 50m, OperationDate = Stamp, CreatedByUserId = Actor });
        await db.SaveChangesAsync();

        Assert.True((await PreviewAsync(controller, request)).CanMerge);
        Assert.IsType<OkObjectResult>((await controller.MergeContacts(request, default)).Result);
        db.ChangeTracker.Clear();
        Assert.False(await db.LegalEntities.AnyAsync(x => x.Id == Duplicate));
        Assert.Equal(Primary, (await db.Payments.SingleAsync()).LegalEntityId);
        var balance = await db.ClientBalanceTransactions.SingleAsync();
        Assert.Equal(Primary, balance.LegalEntityId);
        Assert.Null(balance.SellerCompanyId);
        Assert.Equal(100m, balance.Amount);
        Assert.Equal(Duplicate, (await db.BalanceApplicationReceipts.SingleAsync()).LegalEntityId);
        Assert.Equal(Duplicate, (await db.CompanyBrandImageVersions.SingleAsync()).LegalEntityId);
        var contract = await db.Contracts.SingleAsync();
        Assert.Equal(Duplicate, contract.SellerCompanyId);
        Assert.Equal(snapshot, contract.SellerSnapshotJson);
        var restored = await new DocumentSellerService(db).ResolveAsync(contract, null, false, default);
        Assert.Equal(image.DataUrl, restored?.LogoDataUrl);
    }

    private static PaymentContext Context()
        => new(new DbContextOptionsBuilder<PaymentContext>().UseSqlite("Data Source=:memory:").Options);

    private static async Task<(ContactsController Controller, ContactMergeRequest Request)> SeedAsync(
        PaymentContext db, bool legal, bool quick = false)
    {
        await db.Database.OpenConnectionAsync();
        await db.Database.EnsureCreatedAsync();
        var permissions = new[] { RolePermissionCatalog.Clients, RolePermissionCatalog.LegalEntities }
            .Select(section => new RolePermission
            {
                Section = section,
                CanView = true,
                CanCreate = true,
                CanEdit = true,
                CanDelete = true,
                ViewScope = DataVisibilityScope.Own,
            }).ToList();
        db.Users.Add(new User
        {
            Id = Actor,
            Email = "history@example.test",
            FullName = "Сотрудник",
            PasswordHash = "test",
            Role = new Role { Name = "contacts-only", Permissions = permissions },
            IsActive = true,
            IsApproved = true,
        });
        // Equal IDs in different tables must never imply a relationship.
        foreach (var id in new[] { Primary, Duplicate })
        {
            db.Clients.Add(new Client { Id = id, Name = $"Клиент {id}", ResponsibleUserId = Actor, IsActive = true });
            db.LegalEntities.Add(new LegalEntity { Id = id, ShortName = $"Организация {id}", ResponsibleUserId = Actor });
        }
        if (quick) db.ExternalContacts.Add(new ExternalContact
        {
            Id = Primary,
            ContactType = legal ? "Organization" : "Person",
            FullName = "Контакт",
            ResponsibleUserId = Actor,
            IsActive = true,
        });
        db.Payments.Add(new Payment
        {
            Id = PaymentId,
            Date = Stamp,
            Amount = 100m,
            ClientId = legal ? null : Duplicate,
            LegalEntityId = legal ? Duplicate : null,
        });
        await db.SaveChangesAsync();
        var controller = new ContactsController(db, new FormRequirementsService(db), new ConfigurationBuilder().Build())
        {
            ControllerContext = new ControllerContext
            {
                HttpContext = new DefaultHttpContext
                {
                    User = new ClaimsPrincipal(new ClaimsIdentity([new Claim(ClaimTypes.NameIdentifier, Actor.ToString())], "test")),
                },
            },
        };
        var kind = legal ? "legal" : "client";
        return (controller, new ContactMergeRequest
        {
            PrimarySourceType = quick ? "external" : kind,
            PrimarySourceId = Primary,
            DuplicateSourceType = kind,
            DuplicateSourceId = Duplicate,
        });
    }

    private static async Task<ContactsController.ContactMergePreview> PreviewAsync(ContactsController controller, ContactMergeRequest request)
        => Assert.IsType<ContactsController.ContactMergePreview>(Assert.IsType<OkObjectResult>((await controller.PreviewMerge(request, default)).Result).Value);

    private static async Task AssertBlockedAsync(PaymentContext db, ContactsController controller, ContactMergeRequest request)
    {
        var result = Assert.IsType<ConflictObjectResult>((await controller.MergeContacts(request, default)).Result);
        var conflict = Assert.IsType<ContactsController.ContactMergePreview>(result.Value);
        var preview = await PreviewAsync(controller, request);
        foreach (var outcome in new[] { conflict, preview })
        {
            Assert.False(outcome.CanMerge);
            Assert.Equal(0, outcome.AffectedLinks);
            Assert.Equal("Объединение нарушит связь с историей операций. Требуется отдельная проверка.", Assert.Single(outcome.Conflicts));
        }
        db.ChangeTracker.Clear();
        var payment = await db.Payments.SingleAsync(x => x.Id == PaymentId);
        Assert.Equal(Duplicate, request.DuplicateSourceType == "client" ? payment.ClientId : payment.LegalEntityId);
        Assert.Equal(2, await db.Clients.CountAsync());
        Assert.Equal(2, await db.LegalEntities.CountAsync());
        Assert.False(await db.ObjectAuditEvents.AnyAsync(x => x.ObjectType == "contact-merge"));
        Assert.Null(db.Database.CurrentTransaction);
    }
}
