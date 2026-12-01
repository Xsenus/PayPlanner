using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Banking;
using PayPlanner.Api.Services.Invoices;

namespace PayPlanner.Api.Controllers;

public partial class MoneyOperationsController
{
    public sealed record LateReceiptCreditRequest(int ConsentDocumentId, int ConsentVersion, bool ConfirmedConsent);
    public sealed record LateReceiptCreditResult(bool AlreadyCredited);
    private sealed record LateReceiptCreditSource(int InvoiceId, int CompanyId, int CaseId, int? ClientId, int? LegalEntityId);
    private sealed record CreditEvidence(int Id, int Version, string FileName, string Path, string ContentType);

    private async Task<IActionResult> ReadLateReceiptCreditEvidenceAsync(int id, CancellationToken ct)
    {
        if (await RequireLateReceiptCreditAccessAsync(id, ct) is { } denied) return denied;
        var operation = await _db.MoneyOperations.AsNoTracking().SingleOrDefaultAsync(item => item.Id == id, ct);
        if (operation is null) return NotFound();
        var receipt = await _db.BankLateInvoiceReceipts.AsNoTracking().SingleOrDefaultAsync(item => item.MoneyOperationId == id, ct);
        if (receipt is null || receipt.RefundTaskId.HasValue || receipt.BalanceTransactionId.HasValue) return NotFound();
        if (await ResolveLateReceiptCreditSourceAsync(operation, receipt.InvoiceId, ct) is not { } source)
            return BadRequest("Для зачисления нужно подтвердить счёт, плательщика и дело по договору.");

        var documents = await _db.ClientCaseDocuments.AsNoTracking()
            .Where(document => document.ClientCaseId == source.CaseId && document.SizeBytes > 0 && document.Version > 0)
            .OrderByDescending(document => document.UploadedAt).ThenByDescending(document => document.Id).Take(60)
            .Select(document => new { document.Id, document.Version, FileName = document.OriginalFileName }).ToListAsync(ct);
        return Ok(new { source.CaseId, Documents = documents });
    }

    private async Task<IActionResult> PostLateReceiptCreditAsync(int id, LateReceiptCreditRequest request, CancellationToken ct)
    {
        if (await RequireLateReceiptCreditAccessAsync(id, ct) is { } denied) return denied;
        if (GetCurrentUserId() is not int actorId || actorId <= 0) return Unauthorized();
        if (!request.ConfirmedConsent || request.ConsentDocumentId <= 0 || request.ConsentVersion <= 0)
            return BadRequest("Приложите письменное согласие клиента и подтвердите, что оно относится к этой сумме.");

        var snapshot = await _db.MoneyOperations.AsNoTracking().SingleOrDefaultAsync(item => item.Id == id, ct);
        if (snapshot?.MoneyAccountId is not int accountId) return NotFound();
        var before = await _db.BankLateInvoiceReceipts.AsNoTracking().SingleOrDefaultAsync(item => item.MoneyOperationId == id, ct);
        if (before is null) return NotFound();
        if (await ResolveLateReceiptCreditSourceAsync(snapshot, before.InvoiceId, ct) is not { } source)
            return BadRequest("Для зачисления нужно подтвердить счёт, плательщика и дело по договору.");

        if (before.BalanceTransactionId.HasValue) return ReplayLateReceiptCredit(before, request);
        if (before.RefundTaskId.HasValue) return Conflict("По поступлению уже оформлен возврат.");

        var evidence = await ReadCreditEvidenceAsync(source.CaseId, request, ct);
        if (evidence is null || !await CaseDocumentAvailability.ExistsAsync(evidence.Id, evidence.Path, evidence.FileName,
                evidence.ContentType, _caseDocumentStorage, _productStorageReader, ct))
            return BadRequest("Файл согласия недоступен или его версия изменилась. Выберите документ заново.");

        return await RunMoneyInvoiceMutationAsync(true, async () =>
        {
            var lease = await LeaseMoneyAccountsAsync([accountId], static permission => permission.CanEdit, ct, allowExistingBankState: true);
            if (lease.Error is not null) return lease.Error;
            var operation = await LockMoneyOperationAsync(snapshot, ct);
            if (operation is null) return Conflict("Поступление изменилось. Обновите журнал.");
            if (await RequireLateReceiptCreditAccessAsync(id, ct) is { } accessChanged) return accessChanged;
            var receipt = await _db.BankLateInvoiceReceipts.SingleOrDefaultAsync(item => item.MoneyOperationId == id, ct);
            if (receipt is null) return NotFound();
            if (receipt.BalanceTransactionId.HasValue) return ReplayLateReceiptCredit(receipt, request);
            if (receipt.RefundTaskId.HasValue) return Conflict("По поступлению уже оформлен возврат.");

            if (await _db.ClientCases.Where(item => item.Id == source.CaseId)
                    .ExecuteUpdateAsync(setters => setters.SetProperty(item => item.Title, item => item.Title), ct) != 1
                || await _db.ClientCaseDocuments.Where(item => item.Id == evidence.Id && item.ClientCaseId == source.CaseId
                        && item.Version == evidence.Version && item.SizeBytes > 0)
                    .ExecuteUpdateAsync(setters => setters.SetProperty(item => item.StoragePath, item => item.StoragePath), ct) != 1
                || await ReadCreditEvidenceAsync(source.CaseId, request, ct) != evidence
                || await ResolveLateReceiptCreditSourceAsync(operation, receipt.InvoiceId, ct) != source)
                return Conflict("Сведения о поступлении или документе изменились. Повторите проверку.");

            var now = DateTime.UtcNow;
            var actorName = User.GetDisplayName();
            receipt.ConsentDocumentId = evidence.Id;
            receipt.ConsentDocumentVersion = evidence.Version;
            receipt.BalanceTransaction = new ClientBalanceTransaction
            {
                ClientId = source.ClientId,
                LegalEntityId = source.LegalEntityId,
                SellerCompanyId = source.CompanyId,
                InvoiceId = source.InvoiceId,
                Direction = ClientBalanceDirection.Credit,
                Type = ClientBalanceTransactionType.LateReceiptCredit,
                Amount = operation.Amount,
                ExternalKey = $"bank-late-receipt-credit:{id}",
                Description = $"Зачисление поступления № {id} после сторно по письменному согласию клиента.",
                CreatedAt = now,
                CreatedByUserId = actorId,
                CreatedByUserName = actorName,
            };
            await _db.SaveChangesAsync(ct);
            _db.ObjectAuditEvents.Add(new ObjectAuditEvent
            {
                ObjectType = "moneyOperation",
                ObjectId = id,
                Action = "LATE_RECEIPT_CREDIT_POSTED",
                Description = "Поступление после сторно зачислено на баланс клиента.",
                ActorUserId = actorId,
                ActorUserName = actorName,
                CreatedAt = now,
                MetadataJson = JsonSerializer.Serialize(new
                {
                    source.CompanyId,
                    source.InvoiceId,
                    receipt.BalanceTransactionId,
                    receipt.ConsentDocumentId,
                    receipt.ConsentDocumentVersion,
                    operation.Amount,
                }),
            });
            await _db.SaveChangesAsync(ct);
            if (await RefreshMoneyMutationAccessAsync(lease.Accounts.Values, static permission => permission.CanEdit, ct) is { } changed)
                return changed;
            if (await RequireLateReceiptCreditAccessAsync(id, ct) is { } finalDenied) return finalDenied;
            return Ok(new LateReceiptCreditResult(AlreadyCredited: false));
        }, ct);
    }

    private IActionResult ReplayLateReceiptCredit(BankLateInvoiceReceipt receipt, LateReceiptCreditRequest request)
        => receipt.ConsentDocumentId == request.ConsentDocumentId && receipt.ConsentDocumentVersion == request.ConsentVersion
            ? Ok(new LateReceiptCreditResult(AlreadyCredited: true))
            : Conflict("Поступление уже зачислено с другим документом согласия.");

    private async Task<IActionResult?> RequireLateReceiptCreditAccessAsync(int id, CancellationToken ct)
    {
        if (await RequirePaymentsPermissionAsync(static permission => permission.CanEdit, ct) is { } forbidden) return forbidden;
        if (!await _db.HasApprovedUserSectionPermissionAsync(User, RolePermissionCatalog.AccrualReversals,
                static permission => permission.CanView && permission.CanCreate, ct))
            return Forbid();
        return await CanAccessCustomMoneyOperationAsync(id, moneyAccess!.Visibility, ct) ? null : NotFound();
    }

    private Task<CreditEvidence?> ReadCreditEvidenceAsync(int caseId, LateReceiptCreditRequest request, CancellationToken ct)
        => _db.ClientCaseDocuments.AsNoTracking().Where(item => item.Id == request.ConsentDocumentId
                && item.ClientCaseId == caseId && item.Version == request.ConsentVersion && item.SizeBytes > 0)
            .Select(item => new CreditEvidence(item.Id, item.Version, item.OriginalFileName, item.StoragePath, item.ContentType))
            .SingleOrDefaultAsync(ct);

    private async Task<LateReceiptCreditSource?> ResolveLateReceiptCreditSourceAsync(MoneyOperation operation, int? invoiceId, CancellationToken ct)
    {
        if (invoiceId is not > 0 || operation.Source != MoneyOperationSource.Bank || operation.Direction != MoneyOperationDirection.Income
            || operation.AccountingType != MoneyOperationAccountingType.Fact || operation.Amount <= 0
            || !MoneyOperationInvoiceAllocationService.HasConfirmedRubleCurrency(operation) || operation.LinkedInvoiceId.HasValue
            || operation.MatchStatus != MoneyOperationMatchStatus.ClarificationRequired || !operation.BankStatementImportBatchId.HasValue
            || string.IsNullOrWhiteSpace(operation.SourceMovementKey) || string.IsNullOrWhiteSpace(operation.CounterpartyName))
            return null;

        var moneyInvoice = await ResolveMoneyInvoiceAccessAsync(operation, forWrite: true, ct);
        if (moneyInvoice is null || !await _db.BankStatementImportBatches.AsNoTracking().AnyAsync(batch =>
                batch.Id == operation.BankStatementImportBatchId && batch.CompanyId == moneyInvoice.CompanyId
                && batch.MoneyAccountId == operation.MoneyAccountId, ct)) return null;
        var cases = await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Cases, ct, requireApprovedUser: true);
        if (cases?.Permission?.CanView != true) return null;

        var headers = InvoicePaymentAccess.ScopeHeaders(_db, moneyInvoice.Section, moneyInvoice.CompanyId);
        var source = await (
            from reversal in _db.InvoiceAccrualReversals.AsNoTracking().Where(item => item.InvoiceId == invoiceId && item.Lines.Any())
            join header in headers on reversal.InvoicePaymentId equals header.Id
            join process in _db.ContractTerminationProcesses.AsNoTracking() on reversal.TerminationProcessId equals process.Id
            join clientCase in _db.ClientCases.AsNoTracking().ApplyClientCaseVisibility(cases.Visibility)
                on process.ConfirmationCaseId equals (int?)clientCase.Id
            where header.InvoiceId == invoiceId && header.Type == PaymentType.Income && header.ContractId == process.ContractId
                && (header.ClientId.HasValue != header.LegalEntityId.HasValue)
                && clientCase.ClientId == header.ClientId && clientCase.LegalEntityId == header.LegalEntityId
            select new
            {
                CaseId = clientCase.Id,
                header.ClientId,
                header.LegalEntityId,
                InvoiceNumber = header.Invoice!.Number,
                Person = header.Client == null ? null : header.Client.Name,
                Company = header.LegalEntity == null ? null : header.LegalEntity.FullName,
                ShortCompany = header.LegalEntity == null ? null : header.LegalEntity.ShortName,
                reversal.EffectiveDate,
                reversal.PostedAtUtc,
            }).SingleOrDefaultAsync(ct);
        if (source is null || operation.Date.Date <= source.EffectiveDate.Date || operation.Date.Date <= source.PostedAtUtc.Date
            || !BankStatementImportRules.HasExplicitInvoiceNumber(operation.Purpose, source.InvoiceNumber))
            return null;
        var payer = BankStatementImportRules.NormalizeNameForMatch(operation.CounterpartyName);
        if (payer.Length < 4 || !new[] { source.Person, source.Company, source.ShortCompany }.OfType<string>()
                .Any(name => BankStatementImportRules.NormalizeNameForMatch(name) == payer))
            return null;
        if (await _db.Payments.AsNoTracking().AnyAsync(header => header.InvoiceId.HasValue && header.InvoiceId != invoiceId
            && header.DocumentKind == DocumentKind.Invoice && header.Type == PaymentType.Income
            && header.SellerCompanyId == moneyInvoice.CompanyId && header.Invoice!.Number == source.InvoiceNumber, ct)) return null;
        return new LateReceiptCreditSource(invoiceId.Value, moneyInvoice.CompanyId, source.CaseId, source.ClientId, source.LegalEntityId);
    }
}
