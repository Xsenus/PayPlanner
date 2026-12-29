using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Banking;
using PayPlanner.Api.Services.Companies;
using PayPlanner.Api.Services.Payments;

namespace PayPlanner.Api.Controllers;

public partial class InvoicesController
{
    private const string InvoiceCreditCommandVersion = "invoice-create-credit-v1";
    private const string InvoiceCreditChanged = "Баланс изменился или суммы недостаточно. Обновите данные и проверьте сумму зачёта.";
    private sealed record InvoiceCreditSource(int CompanyId, decimal Balance, Guid RequestId, decimal Amount, string CommandHash);

    [HttpGet("creation-credit")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<IActionResult> GetCreationCredit([FromQuery] int? clientId, [FromQuery] int? legalEntityId,
        [FromQuery] int? sellerCompanyId, [FromQuery] int? sellerBranchId, CancellationToken ct)
    {
        if (!HasSingleCounterpartyOwner(clientId, legalEntityId)) return BadRequest();
        var access = await ResolveInvoiceCreditAccessAsync(clientId, legalEntityId, ct);
        if (access is null) return Forbid();
        var company = await ResolveInvoiceCreditCompanyAsync(sellerCompanyId, sellerBranchId, access, ct);
        if (company is null) return Ok(new { clientId, legalEntityId, sellerCompanyId = (int?)null, balance = 0m });
        var balance = await ClientBalanceService.GetSellerBalanceAsync(_db, clientId, legalEntityId, company.Value, ct);
        return Ok(new { clientId, legalEntityId, sellerCompanyId = company, balance = Math.Max(0m, balance) });
    }

    private async Task<ActionResult<InvoiceDto>> CreateWithCreditAsync(UpsertInvoiceRequest request,
        InvoiceCreationCreditRequest credit, CancellationToken ct)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        if (User.GetUserId() is not int actor || actor <= 0) return Unauthorized();
        if (request.ClientRequestId.HasValue)
            return BadRequest(new { message = "Для счёта с зачётом укажите только идентификатор попытки зачёта." });
        if (!HasSingleCounterpartyOwner(request.ClientId, request.LegalEntityId) || request.Type != PaymentType.Income
            || request.Status is not (PaymentStatus.Pending or PaymentStatus.Overdue) || request.PaidDate.HasValue
            || credit.RequestId == Guid.Empty || credit.SellerCompanyId <= 0 || credit.Amount <= 0m
            || credit.Amount != Math.Round(credit.Amount, 2) || credit.Amount > request.Amount)
            return BadRequest(new { message = "Проверьте сумму зачёта. Переплату можно использовать для нового неоплаченного входящего счёта." });

        var hash = Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(request)));
        BalanceApplicationLease? lease = null;
        try
        {
            lease = await BalanceApplicationLease.BeginWithSettingsSnapshotAsync(_db, actor, ct);
            if (_db.Database.IsNpgsql()) await _db.Database.ExecuteSqlRawAsync("SET LOCAL lock_timeout = '2s'", ct);
            var access = await ResolveInvoiceCreditAccessAsync(request.ClientId, request.LegalEntityId, ct);
            if (access is null) return Forbid();

            var existing = await _db.BalanceApplicationReceipts.AsNoTracking().SingleOrDefaultAsync(item => item.RequestId == credit.RequestId, ct);
            if (existing is not null)
                return await ReadCreatedInvoiceWithCreditAsync(existing, actor, credit.SellerCompanyId, hash, access, ct);

            var company = await ResolveInvoiceCreditCompanyAsync(request.SellerCompanyId, request.SellerBranchId, access, ct);
            if (company is not int companyId || companyId != credit.SellerCompanyId)
                return Conflict(new { message = "Компания счёта изменилась или недоступна. Проверьте продавца и заново выберите зачёт." });
            var balance = await ClientBalanceService.GetSellerBalanceAsync(_db, request.ClientId, request.LegalEntityId, companyId, ct);
            if (balance < credit.Amount) return Conflict(new { message = InvoiceCreditChanged });

            return await CreateInvoiceAsync(request, new InvoiceCreditSource(companyId, balance, credit.RequestId, credit.Amount, hash), lease, ct);
        }
        catch (Exception error) when (BalanceApplicationLease.IsConflict(error)
            && (lease?.CommitStarted != true || BalanceApplicationLease.IsDefiniteDatabaseAbort(error)))
        {
            return Conflict(new { message = FinancialConcurrencyGuard.ConflictMessage });
        }
        finally
        {
            if (lease is not null) await lease.DisposeAsync();
        }
    }

    private async Task<BankStatementImportAccessContext?> ResolveInvoiceCreditAccessAsync(int? clientId, int? legalEntityId, CancellationToken ct)
    {
        if (await RequireAccountsPermissionAsync(permission => permission.CanView && permission.CanCreate, ct) is not null)
            return null;
        var money = await BankStatementImportAccess.ResolveAsync(_db, User, ct);
        if (money is null || !money.Visibility.SeesAll || !money.Permission.CanEdit) return null;
        var party = await _db.ResolveDataVisibilityAsync(User, clientId.HasValue ? RolePermissionCatalog.Clients : RolePermissionCatalog.LegalEntities, ct);
        if (party is null) return null;
        var visible = clientId.HasValue
            ? await _db.Clients.AsNoTracking().ApplyClientVisibility(party).AnyAsync(item => item.Id == clientId, ct)
            : await _db.LegalEntities.AsNoTracking().ApplyLegalEntityVisibility(party).AnyAsync(item => item.Id == legalEntityId, ct);
        return visible ? money : null;
    }

    private async Task<int?> ResolveInvoiceCreditCompanyAsync(int? companyId, int? branchId, BankStatementImportAccessContext access, CancellationToken ct)
    {
        if (companyId is null && branchId.HasValue) return null;
        var company = companyId ?? (await OwnCompanyRegistry.ReadStateAsync(_db, ct)).SelectedDefaultId();
        if (company is not > 0 || !access.AllowedCompanyIds.Contains(company.Value)
            || await _documentSeller.ValidateSelectionAsync(company, branchId, ct) is not null) return null;
        return company;
    }

    private async Task<ActionResult<InvoiceDto>> ReadCreatedInvoiceWithCreditAsync(BalanceApplicationReceipt receipt,
        int actor, int companyId, string hash, BankStatementImportAccessContext access, CancellationToken ct)
    {
        if (receipt.ActorUserId != actor || !access.AllowedCompanyIds.Contains(companyId)) return NotFound();
        if (receipt.CommandVersion != InvoiceCreditCommandVersion || receipt.State != BalanceApplicationState.Committed
            || receipt.CommandSha256 != hash)
            return Conflict(new { message = "Состав этой попытки создания уже зафиксирован. Проверьте журнал счетов перед повторным созданием." });
        var visibility = await _db.ResolveDataVisibilityAsync(User, RolePermissionCatalog.Accounts, ct);
        if (visibility is null) return Forbid();
        var payment = await BuildVisibleInvoicePaymentsQuery(trackChanges: false, visibility)
            .SingleOrDefaultAsync(item => item.Id == receipt.PaymentId && item.SellerCompanyId == companyId
                && item.ClientId == receipt.ClientId && item.LegalEntityId == receipt.LegalEntityId, ct);
        if (payment is null) return NotFound();
        var dto = await LoadInvoiceDtoAsync(payment.Id, ct);
        ApplyPersistedPaymentState(dto, payment);
        return Created($"/api/invoices/{dto.Id}", dto);
    }

    private async Task<ActionResult?> PostInvoiceCreationCreditAsync(Payment payment, InvoiceCreditSource source, CancellationToken ct)
    {
        if (payment.InvoiceId is not int invoiceId || payment.SellerCompanyId != source.CompanyId)
            return Conflict(new { message = InvoiceCreditChanged });
        var installments = await _db.Payments.Where(item => item.InvoiceId == invoiceId && item.Id != payment.Id)
            .OrderBy(item => item.Date).ThenBy(item => item.Id).ToListAsync(ct);
        foreach (var installment in installments)
        {
            // These generated payments were inserted by this creation in the same transaction.
            installment.SellerCompanyId = payment.SellerCompanyId;
            installment.SellerBranchId = payment.SellerBranchId;
        }
        var targets = installments.Count == 0 ? [payment] : installments;
        using var invariant = new PaymentCreditInvariantScope(_db);
        var now = DateTime.UtcNow;
        if (!await ClientBalanceService.ApplySellerCreditToInvoiceAsync(_db, payment.ClientId, payment.LegalEntityId, source.CompanyId,
                invoiceId, targets, source.Amount, "Зачёт переплаты при создании счёта",
                $"invoice-create-credit:{source.RequestId:N}:", now, HttpContext, ct))
            return Conflict(new { message = "Сумма зачёта превышает остаток по платежам счёта. Проверьте сумму и график рассрочки." });
        _db.BalanceApplicationReceipts.Add(new BalanceApplicationReceipt
        {
            RequestId = source.RequestId,
            ActorUserId = User.GetUserId()!.Value,
            PaymentId = payment.Id,
            CommandVersion = InvoiceCreditCommandVersion,
            CommandSha256 = source.CommandHash,
            ClientId = payment.ClientId,
            LegalEntityId = payment.LegalEntityId,
            AppliedAmount = source.Amount,
            Balance = source.Balance - source.Amount,
            CreatedAtUtc = now,
        });
        await _db.SaveChangesAsync(ct);
        return await invariant.KeepsAppliedCreditAsync(ct) ? null : Conflict(new { message = PaymentCreditInvariantScope.RejectionMessage });
    }
}
