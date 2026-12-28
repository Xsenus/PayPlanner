using System.Security.Claims;
using System.Text.Json;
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
    [Fact]
    public void TerminationPackageLimitsDistinctPdfsWhileCheckingEveryRestoration()
    {
        var date = new DateOnly(2026, 1, 10);
        var rows = Enumerable.Range(1, 100)
            .Select(id => new ContractTerminationReconciliationRowDto(date, "act", id, $"A{id}", 100m, 100m, 0m))
            .ToList();
        var restored = rows[0] with { Date = date.AddDays(2), Kind = "adjustment", ActDocumentDate = date };
        rows.Add(restored);
        Assert.True(restored.ReferencesAct);
        Assert.Equal(Enumerable.Range(1, 100), ContractsController.TerminationPackageActIds(rows));
        rows.Add(rows[0] with { SourceId = 101, Number = "A101" });
        Assert.Null(ContractsController.TerminationPackageActIds(rows));
    }

    [Fact]
    public void OldActRowsPreserveTheExactSignedJsonAndStillCheckDocumentDates()
    {
        const string json = """{"Date":"2026-01-10","Kind":"act","SourceId":15,"Number":"A1","Amount":100,"Debit":100,"Credit":0}""";
        var row = JsonSerializer.Deserialize<ContractTerminationReconciliationRowDto>(json)!;
        Assert.Equal(json, JsonSerializer.Serialize(row));
        var act = new Act
        {
            Id = 15,
            Number = "A1",
            Amount = 100m,
            Date = new DateTime(2026, 1, 10),
        };
        Assert.True(ContractsController.MatchesTerminationAct(act, row));
        Assert.False(ContractsController.MatchesTerminationAct(act, row with { Kind = "adjustment" }));
        Assert.False(ContractsController.MatchesTerminationAct(act, row with { Date = row.Date.AddDays(1) }));
    }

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

        // The signed January correction predates the approval workflow. Both new versions
        // are dated before the decisions, and the older document is approved last.
        var earlier = NewCorrection(standaloneAct, "2002/2", Feb(1), 85m, ActWorkflowStatus.Approved);
        var newer = NewCorrection(standaloneAct, "2002/3", Feb(2), 105m, ActWorkflowStatus.Signed);
        newer.Status = ActStatus.Signed;
        newer.SignedAt = Feb(19);
        var rejected = NewCorrection(standaloneAct, "2002/4", Feb(3), 180m, ActWorkflowStatus.ApprovalRejected);
        var unsigned = NewCorrection(standaloneAct, "2002/5", Feb(4), 190m, ActWorkflowStatus.NotSigned);
        var linkedCorrection = NewCorrection(linkedAct, "2001/1", Feb(22), 300m, ActWorkflowStatus.Approved);
        var versions = new[] { earlier, newer, rejected, unsigned, linkedCorrection };
        db.Acts.AddRange(versions);
        await db.SaveChangesAsync();
        db.ObjectAuditEvents.AddRange(versions.Select(act => CorrectionEvent(act, "CorrectionCreated", act.Date)));
        db.Add(CorrectionEvent(rejected, "CorrectionReturned", Feb(5)));
        db.Add(CorrectionEvent(newer, "CorrectionApproved", Feb(17)));
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        await VerifyStandalone(Feb(16), correction);
        await VerifyStandalone(Feb(17), newer);

        // Equal timestamps force the audit event ID to decide, even after a later signature.
        db.Add(CorrectionEvent(earlier, "CorrectionApproved", Feb(17)));
        db.Add(CorrectionEvent(linkedCorrection, "CorrectionApproved", Feb(23)));
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        await VerifyStandalone(Feb(19), earlier);
        await CancelCorrection(earlier, Feb(20));
        await VerifyStandalone(Feb(20), newer);
        await CancelCorrection(newer, Feb(21));
        await VerifyStandalone(Feb(21), correction);
        await VerifyStandalone(Feb(19), earlier);

        async Task SetStart(DateTime start)
        {
            (await db.Contracts.FindAsync(contract.Id))!.StartDate = start;
            await db.SaveChangesAsync();
            db.ChangeTracker.Clear();
        }

        await SetStart(Feb(16));
        var backdated = await Preview(Feb(19));
        Assert.Equal(february.Balance, backdated.OpeningBalance);
        Assert.Equal(earlier.Amount - correction.Amount, backdated.Adjustments);
        Assert.Equal(february.Balance + earlier.Amount - correction.Amount, backdated.Balance);
        await SetStart(Feb(20));
        var restored = await Preview(Feb(21));
        Assert.Equal(backdated.Balance, restored.OpeningBalance);
        Assert.Equal(correction.Amount - earlier.Amount, restored.Adjustments);
        Assert.Contains(restored.Rows, row => row.Kind == "adjustment" && row.Date == DateOnly.FromDateTime(Feb(20))
            && row.SourceId == newer.Id && row.Debit == newer.Amount - earlier.Amount);
        Assert.Contains(restored.Rows, row => row.Kind == "adjustment" && row.Date == DateOnly.FromDateTime(Feb(21))
            && row.SourceId == correction.Id && row.Debit == correction.Amount - newer.Amount);
        Assert.Equal(february.Balance, restored.Balance);
        await SetStart(Jan(5));

        (await db.Acts.FindAsync(linkedAct.Id))!.Amount = 1_100m;
        await db.SaveChangesAsync();
        var unmatchedAct = Assert.IsType<ConflictObjectResult>((await controller.GetTerminationReconciliation(contract.Id, DateOnly.FromDateTime(Jan(31)), default)).Result);
        Assert.Contains("связанный акт со счётом", ConflictMessage(unmatchedAct));
        var replaced = await Preview(Feb(23));
        var effectiveLink = Assert.Single(replaced.Rows, row => row.Kind == "linkedAct");
        Assert.Equal(linkedCorrection.Id, effectiveLink.SourceId);
        Assert.Equal(linkedCorrection.Amount, effectiveLink.Amount);
        Assert.Equal(0m, effectiveLink.Debit);
        Assert.Equal(february.Balance, replaced.Balance);
        var draftLink = (await db.Acts.FindAsync(linkedAct.Id))!;
        draftLink.Status = ActStatus.Created;
        draftLink.WorkflowStatus = ActWorkflowStatus.Draft;
        draftLink.SignedAt = null;
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        Assert.DoesNotContain((await Preview(Feb(22))).Rows, row => row.Kind == "linkedAct");
        var approvedLink = await Preview(Feb(23));
        var approvedRow = Assert.Single(approvedLink.Rows, row => row.Kind == "linkedAct");
        Assert.Equal(linkedCorrection.Id, approvedRow.SourceId);
        Assert.Equal(0m, approvedRow.Debit);
        Assert.Equal(february.Balance, approvedLink.Balance);

        await CancelCorrection(correction, Feb(24));
        await CancelCorrection(standaloneAct, Feb(25));
        var closed = await Preview(Feb(25));
        Assert.Equal(february.Balance - correction.Amount, closed.Balance);
        Assert.Equal(february.Balance, (await Preview(Feb(23))).Balance);
        var legacyRoot = IssuedAct("2010", Feb(5), 500m);
        db.Add(legacyRoot);
        db.ContractActs.Add(new() { ContractId = contract.Id, Act = legacyRoot });
        await db.SaveChangesAsync();
        var transferred = NewCorrection(legacyRoot, "2010/1", Feb(6), 380m, ActWorkflowStatus.OnSigning);
        transferred.Status = ActStatus.Transferred;
        transferred.SentForSigningAt = Feb(8);
        var pending = NewCorrection(legacyRoot, "2010/2", Feb(9), 610m, ActWorkflowStatus.OnSigning);
        pending.Status = ActStatus.Transferred;
        pending.SentForSigningAt = Feb(10);
        db.AddRange(transferred, pending);
        await db.SaveChangesAsync();
        db.Add(CorrectionEvent(pending, "CorrectionSubmitted", Feb(9)));
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var beforeTransfer = await Preview(Feb(7));
        var afterTransfer = await Preview(Feb(10));
        Assert.Equal(beforeTransfer.Balance + transferred.Amount - legacyRoot.Amount, afterTransfer.Balance);
        Assert.Contains(afterTransfer.Rows, row => row.Kind == "act" && row.SourceId == transferred.Id);
        Assert.DoesNotContain(afterTransfer.Rows, row => row.Kind == "act" && row.SourceId == pending.Id);
        var laterSignature = (await db.Acts.FindAsync(transferred.Id))!;
        laterSignature.Status = ActStatus.Signed;
        laterSignature.WorkflowStatus = ActWorkflowStatus.Signed;
        laterSignature.SignedAt = Feb(20);
        var intervening = NewCorrection(legacyRoot, "2010/3", Feb(11), 610m, ActWorkflowStatus.Signed);
        intervening.Status = ActStatus.Signed;
        intervening.SignedAt = Feb(12);
        db.Add(intervening);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        Assert.Equal(afterTransfer.Balance, (await Preview(Feb(10))).Balance);
        Assert.Equal(afterTransfer.Balance + intervening.Amount - transferred.Amount, (await Preview(Feb(14))).Balance);
        var afterSignature = await Preview(Feb(20));
        Assert.Contains(afterSignature.Rows, row => row.SourceId == intervening.Id && row.Date == DateOnly.FromDateTime(Feb(12))
            && row.Debit == intervening.Amount - transferred.Amount);
        Assert.Contains(afterSignature.Rows, row => row.SourceId == transferred.Id && row.Date == DateOnly.FromDateTime(Feb(20))
            && row.Debit == transferred.Amount - intervening.Amount);

        var packageRow = Assert.Single(afterSignature.Rows, row => row.ReferencesAct && row.SourceId == intervening.Id);
        Assert.Equal(DateOnly.FromDateTime(Feb(11)), packageRow.ActDocumentDate);
        var archivedRow = JsonSerializer.Deserialize<ContractTerminationReconciliationRowDto>(JsonSerializer.Serialize(packageRow))!;
        Assert.True(ContractsController.MatchesTerminationAct(intervening, archivedRow));
        Assert.False(ContractsController.MatchesTerminationAct(intervening, archivedRow with { ActDocumentDate = archivedRow.Date }));
        Assert.False(ContractsController.MatchesTerminationAct(intervening, archivedRow with { Amount = archivedRow.Amount + 1 }));
        Assert.True(ContractsController.MatchesTerminationAct(newer,
            Assert.Single(restored.Rows, row => row.ReferencesAct && row.SourceId == newer.Id)));
        var unissued = (await db.Acts.FindAsync(legacyRoot.Id))!;
        unissued.Status = ActStatus.Created;
        unissued.WorkflowStatus = ActWorkflowStatus.Draft;
        unissued.SignedAt = null;
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        Assert.Equal(beforeTransfer.Balance - legacyRoot.Amount, (await Preview(Feb(7))).Balance);
        Assert.Equal(afterTransfer.Balance, (await Preview(Feb(10))).Balance);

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

        Act NewCorrection(Act original, string number, DateTime date, decimal amount, string workflow)
            => new()
            {
                OriginalActId = original.Id,
                InvoiceId = original.InvoiceId,
                Number = number,
                Date = date,
                Amount = amount,
                SellerCompanyId = original.SellerCompanyId,
                ClientId = original.ClientId,
                LegalEntityId = original.LegalEntityId,
                WorkflowStatus = workflow,
                CreatedAt = date,
            };

        ObjectAuditEvent CorrectionEvent(Act act, string action, DateTime date)
            => new() { ObjectType = "act", ObjectId = act.Id, Action = action, CreatedAt = date.AddHours(12) };

        async Task CancelCorrection(Act version, DateTime date)
        {
            var act = (await db.Acts.FindAsync(version.Id))!;
            act.Status = ActStatus.Terminated;
            act.WorkflowStatus = ActWorkflowStatus.Cancelled;
            act.CancelledAt = date.AddHours(12);
            db.Add(CorrectionEvent(act, "CorrectionCancelled", date));
            await db.SaveChangesAsync();
            db.ChangeTracker.Clear();
        }

        async Task VerifyStandalone(DateTime date, Act expected)
        {
            var preview = await Preview(date);
            Assert.Equal(february.Balance - correction.Amount + expected.Amount, preview.Balance);
            Assert.Contains(preview.Rows, row => row.Kind is "act" or "adjustment" && row.SourceId == expected.Id);
            Assert.DoesNotContain(preview.Rows, row => row.Kind == "act"
                && (row.SourceId == rejected.Id || row.SourceId == unsigned.Id));
        }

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
