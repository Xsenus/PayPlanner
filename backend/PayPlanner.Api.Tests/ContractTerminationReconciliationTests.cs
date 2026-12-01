using System.Security.Claims;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class ContractTerminationReconciliationTests(PostgreSqlModelTemplate template) : IClassFixture<PostgreSqlModelTemplate>
{
    [Theory]
    [InlineData(false, false)]
    [InlineData(false, true)]
    [InlineData(true, false)]
    [InlineData(true, true)]
    public async Task PreviewUsesDatedFactsAndCountsLinkedDocumentsOnce(bool postgres, bool legalEntity)
    {
        await using var fixture = await BankImportProvenanceModelTests.ModelDatabase.CreateFromModelTemplateAsync(postgres, template);
        var db = fixture.Db;
        const int adminId = 501;
        await TerminationEvidenceTestData.EnableCaseAccessAsync(db, adminId);
        var seller = new LegalEntity { ShortName = "Собственная компания" };
        var other = new LegalEntity { ShortName = "Другая компания" };
        var client = new Client { Name = "Контрагент ФЛ", IsActive = true };
        var organization = new LegalEntity { ShortName = "Контрагент ЮЛ" };
        var unauthorized = new User
        {
            FullName = "Ограниченный редактор",
            Email = "contract-preview-user@example.test",
            PasswordHash = "test",
            IsActive = true,
            IsApproved = true,
            Role = new Role
            {
                Name = "contract-preview-user",
                Permissions = { new RolePermission
                {
                    Section = RolePermissionCatalog.Contracts,
                    CanView = true,
                    CanEdit = true,
                    ViewScope = DataVisibilityScope.All,
                } },
            },
        };
        db.AddRange(seller, other, client, organization, unauthorized);
        await db.SaveChangesAsync();
        var contract = new Contract
        {
            Number = "ТЕСТ-СВЕРКА-1",
            Status = ContractStatus.Concluded,
            SellerCompanyId = seller.Id,
            Date = Jan(1),
            StartDate = Jan(5),
        };
        if (legalEntity) contract.LegalEntityContracts.Add(new() { LegalEntityId = organization.Id });
        else contract.ClientContracts.Add(new() { ClientId = client.Id });
        var account = new MoneyAccount { Name = "Условный рублёвый счёт", Source = MoneyOperationSource.Bank, CompanyId = seller.Id };
        db.AddRange(contract, account, new SystemSetting { Key = "legalEntities.mainCompanyId", Value = seller.Id.ToString() });
        await db.SaveChangesAsync();

        var ordinary = InvoiceHeader("1001", Jan(1), 1000m, 600m);
        var staged = InvoiceHeader("1002", Jan(8), 400m, 100m);
        db.AddRange(ordinary, staged);
        await db.SaveChangesAsync();
        var paidInstallment = Installment(100m, Jan(23), PaymentStatus.Completed);
        var cancelledInstallment = Installment(300m, Jan(26), PaymentStatus.Cancelled);
        var linkedAct = IssuedAct("2001", Jan(10), 350m);
        linkedAct.InvoiceId = ordinary.Id;
        var standaloneAct = IssuedAct("2002", Jan(12), 150m);
        db.AddRange(paidInstallment, cancelledInstallment, linkedAct, standaloneAct);
        db.ContractActs.Add(new() { ContractId = contract.Id, Act = standaloneAct });
        await db.SaveChangesAsync();
        var correction = IssuedAct("2002/1", Jan(22), 120m);
        correction.OriginalActId = standaloneAct.Id;
        db.Add(correction);

        var caseDocument = await TerminationEvidenceTestData.AddDocumentAsync(db, contract.Id);
        var draft = new ContractTerminationProcess
        {
            Id = Guid.NewGuid(),
            Version = Guid.NewGuid(),
            ContractId = contract.Id,
            CreatedAtUtc = Jan(25),
            UpdatedAtUtc = Jan(25),
        };
        db.Add(draft);
        db.Add(new InvoiceAccrualReversal
        {
            Id = Guid.NewGuid(),
            InvoiceId = staged.InvoiceId!.Value,
            InvoicePaymentId = staged.Id,
            TerminationProcessId = draft.Id,
            BasisDocumentId = caseDocument.Id,
            BasisDocumentVersion = caseDocument.Version,
            EffectiveDate = Jan(25),
            ActorUserId = adminId,
            Reason = "Сторно неоплаченного взноса",
            PostedAtUtc = Jan(25),
            Lines = { new InvoiceAccrualReversalLine
            {
                SourcePaymentId = cancelledInstallment.Id,
                OriginalAccrualMinor = 30_000,
                AdjustmentMinor = -30_000,
            } },
        });

        var batch = new BankStatementImportBatch
        {
            FileName = "synthetic-reconciliation.csv",
            CompanyId = seller.Id,
            MoneyAccountId = account.Id,
        };
        var first = BankMovement("statement-1", Jan(16), 200m, MoneyOperationDirection.Income);
        var later = BankMovement("statement-2", Feb(15), 400m, MoneyOperationDirection.Income);
        first.LinkedInvoiceId = ordinary.InvoiceId;
        later.LinkedInvoiceId = ordinary.InvoiceId;
        var late = BankMovement("late-receipt", Jan(29), 150m, MoneyOperationDirection.Income);
        var refund = BankMovement("confirmed-refund", Feb(3), 150m, MoneyOperationDirection.Expense);
        late.MatchStatus = MoneyOperationMatchStatus.ClarificationRequired;
        late.LateInvoiceReceipt = new BankLateInvoiceReceipt
        {
            InvoiceId = staged.InvoiceId,
            RefundTask = new TaskJournalItem { Title = "Подготовить возврат", ObjectName = "Тестовая сверка", DueAt = Feb(3) },
            RefundBankOperation = refund,
        };
        db.AddRange(first, later, late);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var limited = Controller(unauthorized.Id);
        Assert.IsType<ForbidResult>((await limited.GetTerminationReconciliation(contract.Id, DateOnly.FromDateTime(Jan(31)), default)).Result);
        var controller = Controller(adminId);
        Assert.IsType<BadRequestObjectResult>((await controller.GetTerminationReconciliation(contract.Id, DateOnly.FromDateTime(Jan(4)), default)).Result);
        var january = await Preview(Jan(31));
        Assert.Equal(legalEntity ? organization.ShortName : client.Name, january.CounterpartyName);
        Assert.Equal(new DateOnly(2026, 1, 5), january.From);
        Assert.Equal(1000m, january.OpeningBalance);
        Assert.Equal(520m, january.Charged);
        Assert.Equal(-300m, january.Adjustments);
        Assert.Equal(450m, january.Paid);
        Assert.Equal(0m, january.ReturnedOrCredited);
        Assert.Equal(770m, january.Balance);
        var linked = Assert.Single(january.Rows, row => row.Kind == "linkedAct");
        Assert.Equal(350m, linked.Amount);
        Assert.Equal(0m, linked.Debit);
        Assert.Single(january.Rows, row => row.Kind == "receipt" && row.SourceId == first.Id);
        Assert.DoesNotContain(january.Rows, row => row.Kind == "payment" && row.SourceId == ordinary.Id);

        var february = await Preview(Feb(28));
        Assert.Equal(850m, february.Paid);
        Assert.Equal(150m, february.ReturnedOrCredited);
        Assert.Equal(520m, february.Balance);
        Assert.Single(february.Rows, row => row.Kind == "refund" && row.SourceId == refund.Id);
        Assert.Equal(ContractStatus.Concluded, (await db.Contracts.FindAsync(contract.Id))!.Status);

        (await db.Acts.FindAsync(linkedAct.Id))!.Amount = 1_100m;
        await db.SaveChangesAsync();
        var unmatchedAct = Assert.IsType<ConflictObjectResult>((await controller.GetTerminationReconciliation(contract.Id, DateOnly.FromDateTime(Jan(31)), default)).Result);
        Assert.Contains("связанный акт со счётом", ConflictMessage(unmatchedAct));
        (await db.Acts.FindAsync(linkedAct.Id))!.Amount = 350m;
        var corrupt = (await db.MoneyOperations.FindAsync(first.Id))!;
        corrupt.Currency = "EUR";
        await db.SaveChangesAsync();
        Assert.IsType<ConflictObjectResult>((await controller.GetTerminationReconciliation(contract.Id, DateOnly.FromDateTime(Jan(31)), default)).Result);
        (await db.MoneyOperations.FindAsync(first.Id))!.Currency = "RUB";
        account = (await db.MoneyAccounts.FindAsync(account.Id))!;
        account.CompanyId = other.Id;
        await db.SaveChangesAsync();
        Assert.IsType<ConflictObjectResult>((await controller.GetTerminationReconciliation(contract.Id, DateOnly.FromDateTime(Jan(31)), default)).Result);
        account = (await db.MoneyAccounts.FindAsync(account.Id))!;
        account.CompanyId = seller.Id;
        db.Add(new Payment
        {
            ContractId = contract.Id,
            ClientId = ordinary.ClientId,
            LegalEntityId = ordinary.LegalEntityId,
            SellerCompanyId = seller.Id,
            Date = Jan(25),
            LastPaymentDate = Feb(5),
            Amount = 200m,
            PaidAmount = 50m,
            Status = PaymentStatus.Processing,
        });
        await db.SaveChangesAsync();
        var unverifiable = Assert.IsType<ConflictObjectResult>((await controller.GetTerminationReconciliation(contract.Id, DateOnly.FromDateTime(Jan(31)), default)).Result);
        Assert.Contains("даты оплат", ConflictMessage(unverifiable));

        Payment InvoiceHeader(string number, DateTime date, decimal amount, decimal paid)
            => new()
            {
                Date = date,
                Account = number,
                Invoice = new Invoice { Number = number, Date = date },
                ContractId = contract.Id,
                SellerCompanyId = seller.Id,
                ClientId = legalEntity ? null : client.Id,
                LegalEntityId = legalEntity ? organization.Id : null,
                Type = PaymentType.Income,
                DocumentKind = DocumentKind.Invoice,
                Amount = amount,
                PaidAmount = paid,
                Status = PaymentStatus.Processing,
            };

        Payment Installment(decimal amount, DateTime date, PaymentStatus status)
            => new()
            {
                Date = date,
                PlannedDate = date,
                PaidDate = status == PaymentStatus.Completed ? date : null,
                PaidAmount = status == PaymentStatus.Completed ? amount : 0m,
                Amount = amount,
                InvoiceId = staged.InvoiceId,
                ContractId = contract.Id,
                SellerCompanyId = seller.Id,
                ClientId = staged.ClientId,
                LegalEntityId = staged.LegalEntityId,
                Type = PaymentType.Income,
                DocumentKind = DocumentKind.Payment,
                Status = status,
                SystemNotes = InvoiceManagedPaymentRules.InstallmentPaymentMarker,
            };

        Act IssuedAct(string number, DateTime date, decimal amount)
            => new()
            {
                Date = date,
                Number = number,
                Amount = amount,
                SellerCompanyId = seller.Id,
                ClientId = ordinary.ClientId,
                LegalEntityId = ordinary.LegalEntityId,
                SignedAt = date,
                Status = ActStatus.Signed,
                WorkflowStatus = ActWorkflowStatus.Signed,
            };

        MoneyOperation BankMovement(string key, DateTime date, decimal amount, MoneyOperationDirection direction)
            => new()
            {
                Source = MoneyOperationSource.Bank,
                AccountingType = MoneyOperationAccountingType.Fact,
                Currency = "RUB",
                Date = date,
                Amount = amount,
                Direction = direction,
                MoneyAccountId = account.Id,
                BankStatementImportBatch = batch,
                SourceMovementKey = key,
                MatchStatus = MoneyOperationMatchStatus.Matched,
            };

        ContractsController Controller(int userId)
            => new(db, new FormRequirementsService(db))
            {
                ControllerContext = new ControllerContext
                {
                    HttpContext = new DefaultHttpContext
                    {
                        User = new ClaimsPrincipal(new ClaimsIdentity(
                            [new Claim(ClaimTypes.NameIdentifier, userId.ToString())], "test")),
                    },
                },
            };

        async Task<ContractTerminationReconciliationDto> Preview(DateTime date)
            => Assert.IsType<ContractTerminationReconciliationDto>(Assert.IsType<OkObjectResult>(
                (await controller.GetTerminationReconciliation(contract.Id, DateOnly.FromDateTime(date), default)).Result).Value);
    }

    private static DateTime Jan(int day) => new(2026, 1, day);
    private static DateTime Feb(int day) => new(2026, 2, day);
    private static string ConflictMessage(ConflictObjectResult conflict)
        => Assert.IsType<string>(conflict.Value?.GetType().GetProperty("message")?.GetValue(conflict.Value));
}
