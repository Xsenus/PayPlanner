using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Payments;

namespace PayPlanner.Api.Controllers;

public partial class InvoicesController
{
    // Older orders can reference only the receipt, including a single installment.
    private IQueryable<CashOrder> InvoiceCashOrders(int representativeId, int? invoiceId)
        => _db.CashOrders.Where(order => order.PaymentId == representativeId
            || (invoiceId.HasValue && (order.InvoiceId == invoiceId
                || (order.Payment != null && order.Payment.InvoiceId == invoiceId))));

    // Called after acquiring the aggregate lock, before any representative can be forked.
    private async Task<ActionResult?> CheckInvoiceContractChangeAsync(Payment loaded, int? requestedContractId, bool preserveOriginal, CancellationToken ct)
    {
        var current = await _db.Payments.AsNoTracking().Where(p => p.Id == loaded.Id)
            .Select(p => new
            {
                p.InvoiceId,
                p.ContractId,
                p.InvoiceWorkflowStatus,
                p.InvoiceSignedAt,
                p.InvoiceSentForSigningAt,
                p.InvoiceCancelledAt,
                p.Amount,
                p.IsPaid,
                p.PaidAmount,
                p.PaidDate,
                p.LastPaymentDate,
                p.Status
            })
            .SingleOrDefaultAsync(ct);
        if (current == null || current.InvoiceId != loaded.InvoiceId || current.ContractId != loaded.ContractId)
            return Conflict(new { message = "Связи счёта изменились. Откройте счёт заново." });
        if (current.ContractId == requestedContractId) return null;

        if (current.InvoiceWorkflowStatus != InvoiceWorkflowStatus.Draft || current.InvoiceSignedAt.HasValue
            || current.InvoiceSentForSigningAt.HasValue || current.InvoiceCancelledAt.HasValue
            || current.Amount != loaded.Amount || current.PaidAmount != loaded.PaidAmount || current.Status != loaded.Status
            || current.IsPaid != loaded.IsPaid || current.PaidDate != loaded.PaidDate || current.LastPaymentDate != loaded.LastPaymentDate
            // Only a separately retained advance or a verified unpaid plan may carry a summary flag.
            || (!preserveOriginal && (current.IsPaid || current.PaidAmount != 0 || current.PaidDate.HasValue
                || current.LastPaymentDate.HasValue || current.Status is not (PaymentStatus.Pending or PaymentStatus.Overdue)))
            // A legacy schedule can also store a different receipt in an Invoice row.
            || (current.InvoiceId.HasValue && await _db.Payments.AsNoTracking()
                .AnyAsync(p => p.InvoiceId == current.InvoiceId && p.Id != loaded.Id
                    && (p.IsPaid || p.PaidAmount != 0 || p.PaidDate != null || p.LastPaymentDate != null
                        || (p.Status != PaymentStatus.Pending && p.Status != PaymentStatus.Overdue)), ct))
            || (current.InvoiceId.HasValue && await _db.MoneyOperations.AsNoTracking()
                .AnyAsync(op => op.LinkedInvoiceId == current.InvoiceId, ct))
            || await InvoiceCashOrders(loaded.Id, current.InvoiceId).AnyAsync(ct)
            || await _db.ContractInvoices.AsNoTracking()
                .AnyAsync(link => link.InvoiceId == loaded.Id && link.ContractId != requestedContractId, ct)
            || await _db.TaskJournalItems.AsNoTracking().AnyAsync(task => task.BillingInvoiceId == loaded.Id
                && task.BillingContractId.HasValue && task.BillingContractId != requestedContractId, ct)
            || await _db.Acts.AsNoTracking().AnyAsync(a =>
                (a.InvoiceId == loaded.Id || (current.InvoiceId.HasValue && a.Invoice != null && a.Invoice.InvoiceId == current.InvoiceId))
                && (a.Status != ActStatus.Created || a.WorkflowStatus != ActWorkflowStatus.Draft || a.SignedAt != null
                    || a.SentForSigningAt != null || a.CancelledAt != null || a.OriginalActId != null
                    || a.ContractActs.Any(link => link.ContractId != requestedContractId)), ct))
            return Conflict(new { message = "Замена договора затрагивает связанные документы. Требуется согласованная корректировка. Счёт не изменён." });

        // A reversed receipt can look unpaid again. Check the entire schedule
        // before rewriting any links, even when the service did not change.
        var affectedIds = current.InvoiceId is int invoiceId
            ? await _db.Payments.AsNoTracking()
                .Where(p => p.InvoiceId == invoiceId && (!preserveOriginal || p.Id != loaded.Id))
                .Select(p => p.Id).ToArrayAsync(ct)
            : preserveOriginal ? Array.Empty<int>() : new[] { loaded.Id };
        if ((await _db.PreviouslyPaidIdsAsync(affectedIds, ct)).Count != 0)
            return Conflict(new { message = "В истории счёта есть оплата. Для замены договора требуется согласованная корректировка. Счёт не изменён." });

        return null;
    }

    // Read-only view of saved links, not authorization or a list of rows to update.
    [HttpGet("{id:int}/document-links")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public Task<ActionResult<InvoiceDocumentLinksDto>> GetDocumentLinks(int id, CancellationToken ct)
        => ReadDocumentLinksAsync(id, null, null, ct);

    [HttpGet("document-links/from-act/{actId:int}")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public Task<ActionResult<InvoiceDocumentLinksDto>> GetDocumentLinksForAct(int actId, CancellationToken ct)
        => ReadDocumentLinksAsync(null, actId, null, ct);

    [HttpGet("document-links/from-payment/{paymentId:int}")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public Task<ActionResult<InvoiceDocumentLinksDto>> GetDocumentLinksForPayment(int paymentId, CancellationToken ct)
        => ReadDocumentLinksAsync(null, null, paymentId, ct);

    private async Task<ActionResult<InvoiceDocumentLinksDto>> ReadDocumentLinksAsync(
        int? recordId, int? sourceActId, int? sourcePaymentId, CancellationToken ct)
    {
        const int limit = 100;
        var accounts = await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Accounts, ct, requireApprovedUser: true);
        if (accounts?.Permission?.CanView != true) return MissingAccountsVisibilityResult();

        var actAccess = await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Acts, ct, requireApprovedUser: true);
        var paymentAccess = await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Payments, ct, requireApprovedUser: true);
        var invoices = BuildVisibleInvoicePaymentsQuery(false, accounts.Visibility);
        // Act.InvoiceId points at the editor row. Payment.InvoiceId points at the canonical invoice.
        // A display number is never enough to open a document chain.
        if (sourceActId is int actId)
        {
            if (actAccess?.Permission?.CanView != true) return NotFound();
            var source = _db.Acts.AsNoTracking().ApplyActVisibility(actAccess.Visibility)
                .Where(a => a.Id == actId && a.InvoiceId.HasValue);
            invoices = invoices.Where(p => p.DocumentKind == DocumentKind.Invoice
                && source.Any(a => a.InvoiceId == p.Id && a.ClientId == p.ClientId && a.LegalEntityId == p.LegalEntityId));
        }
        else if (sourcePaymentId is int paymentId)
        {
            if (paymentAccess?.Permission?.CanView != true) return NotFound();
            var source = _db.Payments.AsNoTracking().ApplyPaymentVisibility(paymentAccess.Visibility)
                .Where(row => row.Id == paymentId && row.DocumentKind == DocumentKind.Payment && row.InvoiceId.HasValue);
            invoices = invoices.Where(p => p.InvoiceId.HasValue && p.DocumentKind == DocumentKind.Invoice
                && source.Any(row => row.InvoiceId == p.InvoiceId && row.Type == p.Type
                    && row.ClientId == p.ClientId && row.LegalEntityId == p.LegalEntityId));
        }
        else invoices = invoices.Where(p => p.Id == recordId);

        var head = await invoices
            .Select(p => new
            {
                p.Id,
                p.InvoiceId,
                p.ClientId,
                p.LegalEntityId,
                p.ContractId,
                p.SellerCompanyId,
                p.SellerBranchId,
                p.Type,
                p.Account,
                p.InvoiceWorkflowStatus,
                IsIncomingInvoice = p.Type == PaymentType.Income && p.DocumentKind == DocumentKind.Invoice,
                Number = p.Invoice != null ? p.Invoice.Number : p.Account,
                IsDraft = p.DocumentKind == DocumentKind.Invoice && p.InvoiceWorkflowStatus == InvoiceWorkflowStatus.Draft
                    && p.InvoiceSentForSigningAt == null && p.InvoiceSignedAt == null && p.InvoiceCancelledAt == null
                    && !p.IsPaid && p.PaidAmount == 0 && p.PaidDate == null && p.LastPaymentDate == null
                    && (p.Status == PaymentStatus.Pending || p.Status == PaymentStatus.Overdue)
            }).SingleOrDefaultAsync(ct);
        if (head is null) return NotFound();
        var id = head.Id;

        var invoiceContracts = await _db.ContractInvoices.AsNoTracking()
            .Where(link => link.InvoiceId == id).OrderBy(link => link.ContractId)
            .Select(link => link.ContractId).Take(limit + 1).ToListAsync(ct);
        if (head.ContractId is int direct) invoiceContracts.Insert(0, direct);
        var truncated = invoiceContracts.Distinct().Count() > limit;
        var invoice = new InvoiceDocumentLinkDto(id, "invoice", head.Number, head.IsDraft ? "draft" : "correction",
            invoiceContracts.Distinct().Take(limit).ToArray());

        var acts = new List<InvoiceDocumentLinkDto>();
        if (actAccess?.Permission?.CanView == true)
        {
            var candidates = await _db.InvoiceActsForDisplayAsync(User, [id], ct);
            var rows = await candidates.ApplyActVisibility(actAccess.Visibility)
                .Where(a => a.InvoiceId == id || (a.Id != sourceActId && !a.InvoiceId.HasValue && head.Number != null && head.Number != ""
                    && a.InvoiceNumber == head.Number && a.ClientId == head.ClientId && a.LegalEntityId == head.LegalEntityId))
                .OrderByDescending(a => a.Id == sourceActId).ThenBy(a => a.Id)
                .Select(a => new
                {
                    a.Id,
                    a.Number,
                    IsDraft = a.Status == ActStatus.Created && a.WorkflowStatus == ActWorkflowStatus.Draft
                        && a.SentForSigningAt == null && a.SignedAt == null && a.CancelledAt == null,
                    Review = a.InvoiceId == null || a.OriginalActId != null || a.CorrectionActs.Any()
                        || (a.Invoice != null && a.Invoice.SellerCompanyId == null && a.SellerCompanyId != null),
                    Contracts = a.ContractActs.OrderBy(link => link.ContractId).Select(link => link.ContractId).Take(2).ToArray(),
                    Multiple = a.ContractActs.Count() > 2
                })
                .Take(limit + 1).ToListAsync(ct);
            truncated |= rows.Count > limit || rows.Any(row => row.Multiple);
            foreach (var row in rows.Take(limit))
                acts.Add(new(row.Id, "act", row.Number, !row.IsDraft ? "correction" : row.Review ? "review" : "draft", row.Contracts));
        }

        var payments = new List<InvoiceDocumentLinkDto>();
        var reviewableIds = new List<int>();
        if (head.InvoiceId is int invoiceId)
        {
            if (paymentAccess?.Permission?.CanView == true)
            {
                var rows = await _db.Payments.AsNoTracking().ApplyPaymentVisibility(paymentAccess.Visibility)
                    .ApplyUnambiguousInvoiceLinks()
                    .Where(p => p.InvoiceId == invoiceId && p.Id != id && p.DocumentKind != DocumentKind.Invoice)
                    .OrderByDescending(p => p.Id == sourcePaymentId).ThenBy(p => p.Id)
                    .Select(p => new
                    {
                        p.Id,
                        p.ContractId,
                        p.DocumentKind,
                        p.PaymentOrderNumber,
                        Contracts = _db.ContractPayments.Where(link => link.PaymentId == p.Id)
                            .OrderBy(link => link.ContractId).Select(link => link.ContractId).Take(3).ToArray(),
                        Posted = p.DocumentKind == DocumentKind.Payment && p.Status != PaymentStatus.Cancelled
                            && p.AdvanceReviewStatus != PaymentAdvanceReviewStatus.Refunded
                            && (p.IsPaid || p.PaidAmount > 0 || p.Status == PaymentStatus.Completed),
                        Reviewable = p.DocumentKind == DocumentKind.Payment && p.Type == PaymentType.Income
                            && p.ClientId == head.ClientId && p.LegalEntityId == head.LegalEntityId
                            && p.Status != PaymentStatus.Cancelled && (p.IsPaid || p.PaidAmount > 0 || p.Status == PaymentStatus.Completed),
                        Protected = p.IsPaid || p.PaidAmount != 0 || p.PaidDate != null || p.LastPaymentDate != null
                            || (p.Status != PaymentStatus.Pending && p.Status != PaymentStatus.Overdue)
                    })
                    .Take(limit + 1).ToListAsync(ct);
                truncated |= rows.Count > limit;
                foreach (var row in rows.Take(limit))
                {
                    var keys = (row.ContractId is int key ? row.Contracts.Prepend(key) : row.Contracts).Distinct().ToArray();
                    truncated |= keys.Length > 2;
                    var reviewable = head.IsIncomingInvoice && head.ClientId.HasValue != head.LegalEntityId.HasValue
                        && row.Reviewable && keys.Length <= 1;
                    if (reviewable) reviewableIds.Add(row.Id);
                    payments.Add(new(row.Id, row.DocumentKind == DocumentKind.Accrual ? "accrual" : "payment",
                        row.PaymentOrderNumber, row.Protected && keys.Length <= 1 ? "correction" : "review", keys.Take(2).ToArray())
                    {
                        CanReviewService = row.Posted && accounts.Permission.CanEdit && paymentAccess.Permission.CanEdit,
                        CanPrintService = row.Posted && accounts.Permission.CanExport && paymentAccess.Permission.CanExport,
                        CanRequestPaymentReview = reviewable && accounts.Permission.CanEdit && paymentAccess.Permission.CanEdit
                    });
                }
            }
        }

        // Do not return a different chain if the entry document moved or became unavailable mid-read.
        if (sourceActId.HasValue && !acts.Any(row => row.Id == sourceActId)
            || sourcePaymentId.HasValue && !payments.Any(row => row.Id == sourcePaymentId)) return NotFound();

        var contracts = new Dictionary<int, string>();
        var ids = acts.Concat(payments).Append(invoice).SelectMany(row => row.ContractIds).Distinct().ToArray();
        var canEditContracts = false;
        var canPrintCorrection = false;
        var approved = new Dictionary<int, ApprovedPaymentContractDto>();
        if (ids.Length > 0 || reviewableIds.Count > 0)
        {
            var contractAccess = await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Contracts, ct, requireApprovedUser: true);
            canEditContracts = contractAccess?.Permission is { CanView: true, CanEdit: true };
            canPrintCorrection = accounts.Permission.CanExport
                && paymentAccess?.Permission is { CanView: true, CanExport: true }
                && contractAccess?.Permission is { CanView: true, CanExport: true };
            if (ids.Length > 0 && contractAccess?.Permission?.CanView == true)
                contracts = await _db.Contracts.AsNoTracking().ApplyContractVisibility(contractAccess.Visibility)
                    .Where(c => ids.Contains(c.Id)).ToDictionaryAsync(c => c.Id, c => c.Number, ct);
            if (reviewableIds.Count > 0 && contractAccess?.Permission?.CanView == true)
            {
                // Load only the visible decisions on this page. Never return a reason or reviewer.
                var visible = ReviewContracts(contractAccess.Visibility, head.ClientId, head.LegalEntityId,
                    head.SellerCompanyId, head.SellerBranchId);
                var decisions = await _db.PaymentContractCorrections.AsNoTracking()
                    .Where(r => r.InvoicePaymentId == id && r.InvoiceId == head.InvoiceId && reviewableIds.Contains(r.PaymentId)
                        && r.Status == PaymentContractCorrection.Approved && r.DecidedAt.HasValue
                        && r.DecisionByUserId > 0 && r.DecisionByUserId != r.RequestedByUserId
                        && (!r.SourceContractId.HasValue || visible.Any(c => c.Id == r.SourceContractId))
                        && visible.Any(c => c.Id == r.TargetContractId))
                    .Select(r => new PaymentContractCorrection
                    {
                        PaymentId = r.PaymentId,
                        SourceContractId = r.SourceContractId,
                        TargetContractId = r.TargetContractId,
                        SourceVersion = r.SourceVersion,
                        TargetVersion = r.TargetVersion,
                        SourceContractNumber = r.SourceContractNumber,
                        TargetContractNumber = r.TargetContractNumber,
                        DecidedAt = r.DecidedAt
                    }).ToListAsync(ct);
                if (decisions.Count > 0)
                {
                    var saved = new ReviewHead(id, head.InvoiceId, head.ClientId, head.LegalEntityId, head.Type,
                        head.SellerCompanyId, head.SellerBranchId, head.ContractId, head.InvoiceWorkflowStatus,
                        head.Number, head.Account);
                    await CheckApprovedContractsAsync(saved, decisions, payments, visible, paymentAccess!.Visibility, approved, ct);
                }
            }
        }

        var services = await PaymentServiceDecisions.ReadAsync(_db,
            payments.Where(p => p.Kind == "payment").Select(p => p.Id), ct);
        InvoiceDocumentLinkDto Visible(InvoiceDocumentLinkDto row)
            => row with
            {
                ContractIds = row.ContractIds.Where(contracts.ContainsKey).ToArray(),
                CanRequestPaymentReview = row.CanRequestPaymentReview && canEditContracts && row.ContractIds.All(contracts.ContainsKey),
                CanPrintPaymentCorrection = row.Kind == "payment" && canPrintCorrection
                    && (!approved.TryGetValue(row.Id, out var decision) || !decision.Outdated) && reviewableIds.Contains(row.Id)
                    && row.ContractIds.All(contracts.ContainsKey),
                ServiceCorrection = row.Kind == "payment" ? services.GetValueOrDefault(row.Id) : null,
                ApprovedContractChange = row.Kind == "payment" ? approved.GetValueOrDefault(row.Id) : null
            };

        return Ok(new InvoiceDocumentLinksDto(Visible(invoice), acts.Select(Visible).ToArray(),
            payments.Select(Visible).ToArray(), contracts, truncated));
    }

    // Two bounded reads for all approved rows, none when the page has no approval.
    private async Task CheckApprovedContractsAsync(ReviewHead head, List<PaymentContractCorrection> decisions,
        List<InvoiceDocumentLinkDto> payments, IQueryable<Contract> visible, DataVisibilityAccess paymentVisibility,
        Dictionary<int, ApprovedPaymentContractDto> approved, CancellationToken ct)
    {
        var paymentIds = decisions.Select(d => d.PaymentId).ToArray();
        var saved = await ReviewPayments(_db.Payments.AsNoTracking().ApplyPaymentVisibility(paymentVisibility)
            .Where(p => paymentIds.Contains(p.Id)), head).ToDictionaryAsync(p => p.Id, ct);
        var keys = decisions.Select(d => d.TargetContractId)
            .Concat(decisions.Where(d => d.SourceContractId.HasValue).Select(d => d.SourceContractId!.Value))
            .Distinct().ToArray();
        var versions = await visible.Where(c => keys.Contains(c.Id))
            .Select(c => new Contract
            {
                Id = c.Id,
                Number = c.Number,
                Date = c.Date,
                Status = c.Status,
                UpdatedAt = c.UpdatedAt,
                SellerCompanyId = c.SellerCompanyId,
                SellerBranchId = c.SellerBranchId,
                SellerSnapshotJson = c.SellerSnapshotJson
            }).ToDictionaryAsync(c => c.Id, ct);
        var listed = payments.ToDictionary(p => p.Id);
        foreach (var decision in decisions)
        {
            var contractIds = listed[decision.PaymentId].ContractIds;
            if (decision.SourceContractId != (contractIds.Length == 1 ? contractIds[0] : (int?)null)
                || !saved.TryGetValue(decision.PaymentId, out var row)
                || row.Linked.Length > 1 || row.Linked.Any(key => key != decision.SourceContractId)
                || (row.ContractId ?? (row.Linked.Length == 1 ? row.Linked[0] : (int?)null)) != decision.SourceContractId
                || !versions.TryGetValue(decision.TargetContractId, out var target)) continue;
            Contract? original = null;
            if (decision.SourceContractId is int sourceId && !versions.TryGetValue(sourceId, out original)) continue;
            var current = MatchesContractDecision(decision, PaymentVersion(head, row, original), original?.Number, target);
            approved[decision.PaymentId] = new(decision.SourceContractNumber, decision.TargetContractNumber,
                AsReviewUtc(decision.DecidedAt!.Value))
            { Outdated = !current };
        }
    }
}
