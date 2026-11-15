using System.Globalization;
using System.Numerics;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Invoices;

namespace PayPlanner.Api.Services.Storage;

// Technical reservations only. All callers acquire case, work-order and then
// number-scope locks in that order; no storage/provider I/O belongs here.
public sealed class GeneratedFinancialClaims(PaymentContext db)
{
    internal const string AnnualActNumberExhaustedMessage =
        "В годовой серии актов нет следующего номера. Укажите свободный номер вручную.";

    public async Task LockNumberScopeAsync(GeneratedFinancialDocumentKind kind, CancellationToken ct)
    {
        RequireTransaction();
        var id = kind switch
        {
            GeneratedFinancialDocumentKind.Invoice => 1,
            GeneratedFinancialDocumentKind.Act => 2,
            GeneratedFinancialDocumentKind.Contract => 3,
            _ => throw new ArgumentOutOfRangeException(nameof(kind))
        };
        if (await db.GeneratedFinancialNumberScopes.Where(s => s.Id == id)
            .ExecuteUpdateAsync(s => s.SetProperty(p => p.Version, p => p.Version), ct) != 1)
            throw new InvalidOperationException("Missing financial number scope.");
    }

    public async Task<string> NextNumberAsync(GeneratedFinancialDocumentKind kind, int caseId, int workOrderId,
        DateTime date, string? requestedNumber, CancellationToken ct)
    {
        await LockNumberScopeAsync(kind, ct);
        if (kind == GeneratedFinancialDocumentKind.Invoice && InvoiceNumberYear.IncludesWorkOrders(date.Year))
            await InvoiceNumberYear.LockAsync(db, date.Year, ct);
        if (kind == GeneratedFinancialDocumentKind.Act && UsesAnnualActNumbers(date) && string.IsNullOrWhiteSpace(requestedNumber))
            return await NextAnnualActNumberAsync(date, ct) ?? throw new AnnualActNumberExhaustedException(date);

        var prefix = kind switch
        {
            GeneratedFinancialDocumentKind.Invoice => "WO",
            GeneratedFinancialDocumentKind.Act => "WO-ACT",
            _ => "WO-CONTRACT"
        };
        var basis = string.IsNullOrWhiteSpace(requestedNumber) ? $"{prefix}-{caseId}-{workOrderId}" : requestedNumber.Trim();
        var maximumLength = NumberMaxLength(kind);
        // Preserve the first available suffix, but query 128 candidates at once
        // instead of one database round trip for each occupied number.
        for (long first = 1; first <= int.MaxValue; first += 128)
        {
            var candidates = Enumerable.Range(0, (int)Math.Min(128, int.MaxValue - first + 1))
                .Select(offset =>
                {
                    var ordinal = first + offset;
                    var suffix = ordinal == 1 ? "" : "-" + ordinal.ToString(CultureInfo.InvariantCulture);
                    return BuildNumber(basis, suffix, maximumLength);
                }).ToArray();
            var ledger = await LedgerNumbersAsync(kind, date, candidates, ct);
            var pending = await MatchingNumberClaims(kind, date, candidates).Select(c => c.Number).ToArrayAsync(ct);
            var occupied = kind == GeneratedFinancialDocumentKind.Invoice && InvoiceNumberYear.IncludesWorkOrders(date.Year)
                ? ledger.Concat(pending).Select(number => number.Trim()).ToHashSet(StringComparer.OrdinalIgnoreCase)
                : ledger.Concat(pending).ToHashSet(StringComparer.Ordinal);
            var available = candidates.FirstOrDefault(n => !occupied.Contains(n));
            if (available is not null) return available;
        }
        throw new InvalidOperationException("Financial document number suffixes are exhausted.");
    }

    internal static bool UsesAnnualActNumbers(DateTime date) => date.Year >= 2027;

    internal async Task<string?> NextAnnualActNumberAsync(DateTime date, CancellationToken ct)
    {
        RequireTransaction();
        return await PreviewAnnualActNumberAsync(date, ct);
    }

    internal async Task<string?> PreviewAnnualActNumberAsync(DateTime date, CancellationToken ct)
    {
        var numbers = AnnualActs(date).Select(act => act.Number)
            .Concat(NumberClaims(GeneratedFinancialDocumentKind.Act, date).Select(claim => claim.Number));
        var latest = BigInteger.Zero;
        await foreach (var number in numbers.AsAsyncEnumerable().WithCancellation(ct))
        {
            if (number.Length <= Act.NumberMaxLength
                && BigInteger.TryParse(number, NumberStyles.None, CultureInfo.InvariantCulture, out var value)
                && value > latest)
                latest = value;
        }

        var next = (latest + BigInteger.One).ToString(CultureInfo.InvariantCulture);
        return next.Length <= Act.NumberMaxLength ? next : null;
    }

    internal async Task<bool> IsAnnualActNumberTakenAsync(DateTime date, string number, int? excludeId, CancellationToken ct)
    {
        RequireTransaction();
        return await AnnualActs(date).AnyAsync(act => act.Id != excludeId && act.Number == number, ct)
            || await NumberClaims(GeneratedFinancialDocumentKind.Act, date).AnyAsync(claim => claim.Number == number, ct);
    }

    internal async Task<string> NextAnnualCorrectionActNumberAsync(DateTime date, string originalNumber, CancellationToken ct)
    {
        RequireTransaction();
        for (long first = 1; first <= int.MaxValue; first += 128)
        {
            var candidates = Enumerable.Range(0, (int)Math.Min(128, int.MaxValue - first + 1))
                .Select(offset =>
                {
                    var suffix = "-К" + (first + offset).ToString(CultureInfo.InvariantCulture);
                    return BuildNumber(originalNumber, suffix, Act.NumberMaxLength);
                }).ToArray();
            var ledger = await LedgerNumbersAsync(GeneratedFinancialDocumentKind.Act, date, candidates, ct);
            var pending = await MatchingNumberClaims(GeneratedFinancialDocumentKind.Act, date, candidates)
                .Select(claim => claim.Number).ToArrayAsync(ct);
            var occupied = ledger.Concat(pending).ToHashSet(StringComparer.Ordinal);
            var available = candidates.FirstOrDefault(number => !occupied.Contains(number));
            if (available is not null) return available;
        }
        throw new InvalidOperationException("Correction act number suffixes are exhausted.");
    }

    public async Task<bool> ClaimAsync(GeneratedFinancialDocumentAttempt attempt, GeneratedFinancialDomainSnapshot domain, CancellationToken ct)
    {
        RequireTransaction();
        if (domain.Number.Length == 0 || domain.Number.Length > NumberMaxLength(domain.Kind)) return false;
        if (domain.Kind == GeneratedFinancialDocumentKind.Invoice && InvoiceNumberYear.IncludesWorkOrders(domain.Date.Year))
            await InvoiceNumberYear.LockAsync(db, domain.Date.Year, ct);
        var dateKey = DateKey(domain.Date); var kind = KindName(domain.Kind);
        if ((await LedgerNumbersAsync(domain.Kind, domain.Date, [domain.Number], ct)).Length != 0
            || await MatchingNumberClaims(domain.Kind, domain.Date, [domain.Number]).AnyAsync(ct)) return false;
        var sourceKeys = domain.Lines.Select(l => SourceKey(domain.WorkOrderId, l.WorkOrderItemId)).ToArray();
        if (domain.Kind == GeneratedFinancialDocumentKind.Act && (await UsedActSourceKeysAsync(sourceKeys, ct)).Length != 0) return false;
        // A completed or explicitly retired attempt keeps its frozen evidence.
        // Only its obsolete technical number claim is replaced, inside this transaction.
        await db.GeneratedFinancialNumberClaims.Where(c => c.Kind == kind && c.DateKey == dateKey && c.Number == domain.Number
            && db.GeneratedFinancialDocumentAttempts.Any(a => a.Id == c.AttemptId && (a.PublishedDocumentId != null
                || db.CaseDocumentUploadRetirements.Any(r => r.CaseId == a.ClientCaseId && r.ActorId == a.ActorId && r.UploadKey == a.UploadKey))))
            .ExecuteDeleteAsync(ct);
        db.GeneratedFinancialNumberClaims.Add(new() { Attempt = attempt, AttemptId = attempt.Id, Kind = kind, DateKey = dateKey, Number = domain.Number });
        if (domain.Kind == GeneratedFinancialDocumentKind.Act)
            db.GeneratedFinancialActLineClaims.AddRange(domain.Lines.Select(l => new GeneratedFinancialActLineClaim
            { Attempt = attempt, AttemptId = attempt.Id, WorkOrderItemId = l.WorkOrderItemId, SourceKey = SourceKey(domain.WorkOrderId, l.WorkOrderItemId) }));
        return true;
    }

    public async Task<string[]> UsedActSourceKeysAsync(string[] sourceKeys, CancellationToken ct)
    {
        var ledger = await db.Set<ActLineItem>().AsNoTracking().Where(l => sourceKeys.Contains(l.SourceKey)
            && l.Act.WorkflowStatus != ActWorkflowStatus.Cancelled && l.Act.Status != ActStatus.Terminated).Select(l => l.SourceKey).ToArrayAsync(ct);
        var pending = await db.GeneratedFinancialActLineClaims.AsNoTracking().Where(c => sourceKeys.Contains(c.SourceKey)
            && c.Attempt.PublishedDocumentId == null && !db.CaseDocumentUploadRetirements.Any(r => r.CaseId == c.Attempt.ClientCaseId
                && r.ActorId == c.Attempt.ActorId && r.UploadKey == c.Attempt.UploadKey)).Select(c => c.SourceKey).ToArrayAsync(ct);
        return ledger.Concat(pending).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
    }

    internal async Task<bool> OwnsAsync(GeneratedFinancialDocumentAttempt attempt, GeneratedFinancialDomainSnapshot domain, CancellationToken ct)
    {
        if (attempt.PublishedDocumentId.HasValue) return attempt.PublishedDocumentId > 0;
        var kind = KindName(domain.Kind); var date = DateKey(domain.Date);
        if (!await db.GeneratedFinancialNumberClaims.AsNoTracking().AnyAsync(c => c.AttemptId == attempt.Id
            && c.Kind == kind && c.DateKey == date && c.Number == domain.Number, ct)) return false;
        if (domain.Kind != GeneratedFinancialDocumentKind.Act) return true;
        var keys = await db.GeneratedFinancialActLineClaims.AsNoTracking().Where(c => c.AttemptId == attempt.Id)
            .Select(c => new { c.WorkOrderItemId, c.SourceKey }).ToArrayAsync(ct);
        var expected = domain.Lines.Select(l => (l.WorkOrderItemId, SourceKey(domain.WorkOrderId, l.WorkOrderItemId))).ToHashSet();
        return keys.Length == expected.Count && keys.All(k => expected.Contains((k.WorkOrderItemId, k.SourceKey)));
    }

    internal async Task<bool> CanPublishAsync(GeneratedFinancialDocumentAttempt attempt, GeneratedFinancialDomainSnapshot domain, CancellationToken ct)
    {
        if (!await OwnsAsync(attempt, domain, ct)) return false;
        if (attempt.PublishedDocumentId.HasValue) return true;
        if ((await LedgerNumbersAsync(domain.Kind, domain.Date, [domain.Number], ct)).Length != 0) return false;
        if (domain.Kind != GeneratedFinancialDocumentKind.Act) return true;
        var keys = domain.Lines.Select(l => SourceKey(domain.WorkOrderId, l.WorkOrderItemId)).ToArray();
        return !await db.Set<ActLineItem>().AsNoTracking().AnyAsync(l => keys.Contains(l.SourceKey)
            && l.Act.WorkflowStatus != ActWorkflowStatus.Cancelled && l.Act.Status != ActStatus.Terminated, ct)
            && !await db.GeneratedFinancialActLineClaims.AsNoTracking().AnyAsync(c => c.AttemptId != attempt.Id
                && keys.Contains(c.SourceKey) && c.Attempt.PublishedDocumentId == null
                && !db.CaseDocumentUploadRetirements.Any(r => r.CaseId == c.Attempt.ClientCaseId
                    && r.ActorId == c.Attempt.ActorId && r.UploadKey == c.Attempt.UploadKey), ct);
    }

    private IQueryable<GeneratedFinancialNumberClaim> LiveNumberClaims() => db.GeneratedFinancialNumberClaims.AsNoTracking()
        .Where(c => c.Attempt.PublishedDocumentId == null && !db.CaseDocumentUploadRetirements.Any(r => r.CaseId == c.Attempt.ClientCaseId
            && r.ActorId == c.Attempt.ActorId && r.UploadKey == c.Attempt.UploadKey));

    internal IQueryable<string> PendingContractNumbers()
        => PendingContractNumberClaims().Select(claim => claim.Number);

    internal IQueryable<GeneratedFinancialNumberClaim> PendingContractNumberClaims()
        => LiveNumberClaims().Where(claim => claim.Kind == "contract");

    private IQueryable<GeneratedFinancialNumberClaim> NumberClaims(GeneratedFinancialDocumentKind kind, DateTime date)
    {
        if (kind == GeneratedFinancialDocumentKind.Invoice && InvoiceNumberYear.IncludesWorkOrders(date.Year))
            return InvoiceNumberYear.PendingWorkOrderNumbers(db, date.Year);
        var name = KindName(kind);
        var claims = LiveNumberClaims().Where(claim => claim.Kind == name);
        if (kind == GeneratedFinancialDocumentKind.Contract) return claims;
        var day = DateKey(date);
        if (kind != GeneratedFinancialDocumentKind.Act || !UsesAnnualActNumbers(date))
            return claims.Where(claim => claim.DateKey == day);
        var yearPrefix = date.ToString("yyyy-", CultureInfo.InvariantCulture);
        return claims.Where(claim => claim.DateKey.StartsWith(yearPrefix));
    }

    private IQueryable<GeneratedFinancialNumberClaim> MatchingNumberClaims(
        GeneratedFinancialDocumentKind kind, DateTime date, string[] candidates)
    {
        var claims = NumberClaims(kind, date);
        if (kind != GeneratedFinancialDocumentKind.Invoice || !InvoiceNumberYear.IncludesWorkOrders(date.Year))
            return claims.Where(claim => candidates.Contains(claim.Number));
        var normalized = candidates.Select(number => number.Trim().ToLowerInvariant()).ToArray();
        return claims.Where(claim => candidates.Contains(claim.Number.Trim()) || normalized.Contains(claim.Number.Trim().ToLower()));
    }

    private IQueryable<Act> AnnualActs(DateTime date)
    {
        var start = new DateTime(date.Year, 1, 1);
        var acts = db.Acts.IgnoreQueryFilters().AsNoTracking().Where(act => act.Date >= start);
        if (date.Year == DateTime.MaxValue.Year) return acts;
        var end = start.AddYears(1);
        return acts.Where(act => act.Date < end);
    }

    private Task<string[]> LedgerNumbersAsync(GeneratedFinancialDocumentKind kind, DateTime date, string[] candidates, CancellationToken ct)
        => kind switch
        {
            GeneratedFinancialDocumentKind.Invoice => InvoiceLedgerNumbers(date, candidates, ct),
            GeneratedFinancialDocumentKind.Act => (UsesAnnualActNumbers(date) ? AnnualActs(date)
                : db.Acts.AsNoTracking().Where(act => act.Date.Date == date.Date))
                .Where(act => candidates.Contains(act.Number)).Select(act => act.Number).ToArrayAsync(ct),
            GeneratedFinancialDocumentKind.Contract => db.Contracts.AsNoTracking().Where(i => candidates.Contains(i.Number)).Select(i => i.Number).ToArrayAsync(ct),
            _ => throw new ArgumentOutOfRangeException(nameof(kind))
        };

    private Task<string[]> InvoiceLedgerNumbers(DateTime date, string[] candidates, CancellationToken ct)
    {
        var invoices = db.Invoices.AsNoTracking();
        if (!InvoiceNumberYear.IncludesWorkOrders(date.Year))
            return invoices.Where(invoice => invoice.Date.Date == date.Date && candidates.Contains(invoice.Number))
                .Select(invoice => invoice.Number).ToArrayAsync(ct);

        var normalized = candidates.Select(number => number.Trim().ToLowerInvariant()).ToArray();
        return InvoiceNumberYear.ReservedInvoices(db, date.Year, includeActiveOrphans: true)
            .Where(invoice => candidates.Contains(invoice.Number.Trim()) || normalized.Contains(invoice.Number.Trim().ToLower()))
            .Select(invoice => invoice.Number).ToArrayAsync(ct);
    }
    private void RequireTransaction()
    { if (db.Database.CurrentTransaction is null) throw new InvalidOperationException("Financial claims require their capture/publication transaction."); }
    internal static string DateKey(DateTime date) => date.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
    public static string SourceKey(int workOrderId, int itemId) => $"work-order:{workOrderId}:item:{itemId}";
    private static string KindName(GeneratedFinancialDocumentKind kind) => kind switch
    { GeneratedFinancialDocumentKind.Invoice => "invoice", GeneratedFinancialDocumentKind.Act => "act", GeneratedFinancialDocumentKind.Contract => "contract", _ => throw new ArgumentOutOfRangeException(nameof(kind)) };
    private static int NumberMaxLength(GeneratedFinancialDocumentKind kind) => kind switch
    {
        GeneratedFinancialDocumentKind.Invoice => Invoice.NumberMaxLength,
        GeneratedFinancialDocumentKind.Act => Act.NumberMaxLength,
        GeneratedFinancialDocumentKind.Contract => Contract.NumberMaxLength,
        _ => throw new ArgumentOutOfRangeException(nameof(kind))
    };

    private static string BuildNumber(string basis, string suffix, int maximumLength)
    {
        var baseLength = Math.Min(basis.Length, maximumLength - suffix.Length);
        if (baseLength > 0 && char.IsHighSurrogate(basis[baseLength - 1])) baseLength--;
        return basis[..baseLength] + suffix;
    }
}

internal sealed class AnnualActNumberExhaustedException(DateTime date)
    : InvalidOperationException(GeneratedFinancialClaims.AnnualActNumberExhaustedMessage)
{
    internal object ToWorkOrderResponse() => new
    {
        code = "annual-act-number-exhausted",
        message = Message,
        date = DateOnly.FromDateTime(date)
    };
}
