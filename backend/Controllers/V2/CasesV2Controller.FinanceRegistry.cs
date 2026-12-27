using System.Globalization;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Banking;
using PayPlanner.Api.Services.Cases;

namespace PayPlanner.Api.Controllers.V2;

public partial class CasesV2Controller
{
    // The case list can read many batches in a single request.
    private Task<BankStatementImportAccessContext?>? _caseMoneyAccess;
    private Task<BankStatementImportAccessContext?> ResolveCaseMoneyAccessAsync(CancellationToken ct)
        => _caseMoneyAccess ??= BankStatementImportAccess.ResolveAsync(_db, User, ct);

    private sealed record CaseFinanceSnapshot(
        ClientCase Case, BankStatementImportAccessContext Access, bool CompleteContractVisibility,
        List<Payment> Payments, IReadOnlyList<CaseFinancePayment> Balances, decimal IncomeReduction,
        Dictionary<int, Contract> Contracts)
    {
        public bool CompletePaymentVisibility => Access.Visibility.SeesAll
            && Access.OwnCompanyIds.Length == Access.AllowedCompanyIds.Length;
    }

    // Both views start with the same case, seller grants, payment scope and reversal calculations.
    private async Task<ActionResult<CaseFinanceSnapshot>> ReadCaseFinanceAsync(int id, CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanView, ct) is { } forbidden)
            return forbidden;
        var visibility = await ResolveCasesVisibilityAsync(ct);
        if (visibility is null) return MissingCasesVisibilityResult();
        var access = await ResolveCaseMoneyAccessAsync(ct);
        if (access?.Permission.CanView != true) return Forbid();

        var clientCase = await _db.ClientCases.AsNoTracking().ApplyClientCaseVisibility(visibility)
            .Where(item => item.Id == id)
            .Select(item => new ClientCase
            {
                Id = item.Id,
                Title = item.Title,
                FeeAmount = item.FeeAmount,
                ClientId = item.ClientId,
                Client = item.Client == null ? null : new Client { Id = item.Client.Id, Name = item.Client.Name },
                LegalEntity = item.LegalEntity == null ? null : new LegalEntity
                {
                    Id = item.LegalEntity.Id,
                    ShortName = item.LegalEntity.ShortName,
                    FullName = item.LegalEntity.FullName,
                },
            }).FirstOrDefaultAsync(ct);
        if (clientCase is null) return NotFound();

        var visible = _db.Payments.AsNoTracking().ApplyPaymentVisibility(access.Visibility)
            .Where(payment => payment.ClientCaseId == id || payment.InvoiceClientCases.Any(link => link.ClientCaseId == id));
        var scoped = CaseFinanceAccruals.ScopeCompanies(_db, visible, access.AllowedCompanyIds)
            .ApplyUnambiguousInvoiceLinks();
        var payments = await CaseFinanceAccruals.IncludeCaseAccrualSources(_db, scoped)
            .Select(payment => new Payment
            {
                Id = payment.Id,
                ClientId = payment.ClientId,
                ExpenseClientId = payment.ExpenseClientId,
                ClientCaseId = payment.ClientCaseId,
                ContractId = payment.ContractId,
                InvoiceId = payment.InvoiceId,
                InvoiceClientCases = payment.InvoiceClientCases.Select(link => new InvoiceClientCase
                {
                    PaymentId = link.PaymentId,
                    ClientCaseId = link.ClientCaseId,
                }).ToList(),
                SellerCompanyId = payment.SellerCompanyId ?? _db.CompanyBranches
                    .Where(branch => branch.Id == payment.SellerBranchId).Select(branch => (int?)branch.LegalEntityId).FirstOrDefault(),
                SellerBranchId = payment.SellerBranchId,
                DocumentKind = payment.DocumentKind,
                Type = payment.Type,
                Account = payment.Account,
                AccountDate = payment.AccountDate,
                LegacyAccountNumber = payment.LegacyAccountNumber,
                LegacyAccountDate = payment.LegacyAccountDate,
                Amount = payment.Amount,
                PaidAmount = payment.PaidAmount,
                Date = payment.Date,
                PlannedDate = payment.PlannedDate,
                PaidDate = payment.PaidDate,
                LastPaymentDate = payment.LastPaymentDate,
                PaymentDocumentDate = payment.PaymentDocumentDate,
                PaymentOrderNumber = payment.PaymentOrderNumber,
                Status = payment.Status,
                Description = payment.Description,
                InvoiceWorkflowStatus = payment.InvoiceWorkflowStatus,
                SystemNotes = payment.SystemNotes,
                PaymentSource = payment.PaymentSource == null ? null : new PaymentSource { Name = payment.PaymentSource.Name },
            }).ToListAsync(ct);

        var accruals = await CaseFinanceAccruals.ReadAsync(_db, payments, access.Visibility, ct,
            allowedCompanyIds: access.AllowedCompanyIds);
        var finance = accruals.Project(accruals.SelectCandidates(payments));
        var contractsAccess = await _db.ResolveDataVisibilityAsync(User, RolePermissionCatalog.Contracts, ct);
        var contracts = await LoadFinanceContractsAsync(id, payments, access.AllowedCompanyIds, contractsAccess, ct);
        return new CaseFinanceSnapshot(clientCase, access, contractsAccess?.SeesAll == true,
            payments, finance.Payments, finance.IncomeReduction, contracts);
    }

    private async Task<Dictionary<int, Contract>> LoadFinanceContractsAsync(
        int clientCaseId,
        IReadOnlyCollection<Payment> visiblePayments,
        int[] allowedCompanies,
        DataVisibilityAccess? contractsVisibility,
        CancellationToken ct)
    {
        if (contractsVisibility is null)
        {
            return new Dictionary<int, Contract>();
        }

        var paymentIds = visiblePayments.Select(payment => payment.Id).ToArray();
        var linkedContractIds = _db.ClientCaseContracts
            .AsNoTracking()
            .Where(link => link.ClientCaseId == clientCaseId)
            .Select(link => link.ContractId)
            .Concat(_db.Payments.AsNoTracking()
                .Where(payment => paymentIds.Contains(payment.Id) && payment.Contract != null
                    && payment.Contract.SellerCompanyId == payment.SellerCompanyId)
                .Select(payment => payment.ContractId!.Value))
            .Concat(_db.ContractInvoices
                .AsNoTracking()
                .Where(link => paymentIds.Contains(link.InvoiceId) && link.Invoice.SellerCompanyId == link.Contract.SellerCompanyId)
                .Select(link => link.ContractId))
            .Concat(_db.ContractPayments
                .AsNoTracking()
                .Where(link => paymentIds.Contains(link.PaymentId) && link.Payment.SellerCompanyId == link.Contract.SellerCompanyId)
                .Select(link => link.ContractId));

        // Проверка доступа к договору выполняется до материализации; связь с видимым
        // платежом сама по себе не открывает скрытый договор.
        var visible = _db.Contracts.AsNoTracking().ApplyContractVisibility(contractsVisibility);
        var known = BankStatementImportAccess.ScopeKnownDocumentCompanies(_db, visible, allowedCompanies);
        var linkedContracts = await visible
            .Where(contract => (contract.SellerCompanyId == null && contract.SellerBranchId == null)
                || known.Any(allowed => allowed.Id == contract.Id))
            .Where(contract => linkedContractIds.Contains(contract.Id))
            .Select(contract => new Contract
            {
                Id = contract.Id,
                SellerCompanyId = contract.SellerCompanyId,
                Date = contract.Date,
                Title = contract.Title,
                Number = contract.Number,
                Amount = contract.Amount,
                Status = contract.Status,
            })
            .ToListAsync(ct);
        return linkedContracts.ToDictionary(contract => contract.Id);
    }

    public sealed class FinanceRegistryQuery
    {
        public int Page { get; init; } = 1;
        public int PageSize { get; init; } = 20;
        public int? CompanyId { get; init; }
        public string? Kind { get; init; }
        public string? Search { get; init; }
        public string? From { get; init; }
        public string? To { get; init; }
        public string Sort { get; init; } = "dateDesc";
    }

    public sealed record FinanceRegistryRow(
        string Key, string Kind,
        [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] int? DocumentId,
        int CompanyId,
        [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] DateOnly? Date,
        [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? Number,
        string Title,
        [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? Status,
        [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? Direction,
        [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] decimal? Amount,
        [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] decimal? Paid = null,
        [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] decimal? Outstanding = null,
        string Currency = "RUB")
    {
        public string CompanyName { get; init; } = "";
    }

    public sealed record FinanceRegistryCompany(int CompanyId, string CompanyName);
    public sealed record FinanceReconciliation(decimal Accrued, decimal Paid, decimal Outstanding, decimal Actual)
    {
        public decimal Difference => Paid - Actual;
    }
    public sealed record FinanceCompanyTotals(int CompanyId, string CompanyName,
        FinanceReconciliation Income, FinanceReconciliation Expense);
    public sealed record FinanceRegistryPage(int CaseId, int Page, int PageSize, int Total, bool Limited,
        IReadOnlyList<FinanceRegistryCompany> Companies, IReadOnlyList<FinanceCompanyTotals> Totals,
        IReadOnlyList<FinanceRegistryRow> Items);

    private async Task<ActionResult<FinanceRegistryPage>> ReadFinanceRegistryAsync(
        int id, FinanceRegistryQuery query, CancellationToken ct)
    {
        if (query.Page < 1 || query.PageSize is < 1 or > 100 || query.CompanyId < 0
            || query.Search?.Length > 100 || (long)(query.Page - 1) * query.PageSize > int.MaxValue
            || query.Kind is not (null or "invoice" or "accrual" or "payment" or "operation" or "contract" or "act" or "powerOfAttorney")
            || query.Sort is not ("dateAsc" or "dateDesc" or "amountAsc" or "amountDesc"))
            return BadRequest("Проверьте параметры реестра.");
        if (!TryFinanceDay(query.From, out var from) || !TryFinanceDay(query.To, out var to) || from > to)
            return BadRequest("Проверьте период реестра.");

        var source = await ReadCaseFinanceAsync(id, ct);
        if (source.Result is not null) return source.Result;
        var data = source.Value!;
        var accounts = await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Accounts, ct, requireApprovedUser: true);
        var rows = new List<FinanceRegistryRow>();
        var (limited, headers) = await AddFinanceSourcesAsync(rows, id, data.Case.ClientId, data.Access, data.Payments,
            data.Contracts.Values, accounts, ct);
        limited |= !data.CompletePaymentVisibility || !data.CompleteContractVisibility;
        var today = (await ResolveCaseStatusClockAsync(ct)).TodayDate;
        limited |= AddRegistryDocuments(rows, data, headers.ToHashSet(), today);

        // Only names of sellers with an authorized row are returned. The selector
        // remains stable across searches, period changes and later pages.
        var ids = rows.Select(row => row.CompanyId).Distinct().ToArray();
        var names = await _db.LegalEntities.AsNoTracking().Where(company => ids.Contains(company.Id))
            .ToDictionaryAsync(company => company.Id, company => company.ShortName ?? company.FullName, ct);
        var companies = ids.Select(companyId => new FinanceRegistryCompany(companyId,
            companyId == 0 ? "Без компании" : names.GetValueOrDefault(companyId) ?? $"Компания №{companyId}"))
            .OrderBy(company => company.CompanyId == 0).ThenBy(company => company.CompanyId).ToArray();
        var companyNames = companies.ToDictionary(company => company.CompanyId, company => company.CompanyName);
        var search = NormalizeRegistryText(query.Search);
        var selected = rows.Where(row => (!query.CompanyId.HasValue || row.CompanyId == query.CompanyId)
                && (query.Kind == null || row.Kind == query.Kind)
                && (!from.HasValue || row.Date >= from) && (!to.HasValue || row.Date <= to))
            .Select(row => row with { CompanyName = companyNames[row.CompanyId] })
            .Where(row => search.Length == 0 || MatchesRegistrySearch(row, search)).ToList();

        // Documentary rows without balances (e.g. a power of attorney) do not
        // establish that an unknown amount or a foreign currency is zero rubles.
        var totals = selected.Where(row => row.Currency == "RUB" && (row.Paid.HasValue || row.Kind == "operation"))
            .GroupBy(row => row.CompanyId).OrderBy(group => group.Key == 0).ThenBy(group => group.Key)
            .Select(group => new FinanceCompanyTotals(group.Key, companyNames[group.Key],
                Reconcile(group, nameof(PaymentType.Income)), Reconcile(group, nameof(PaymentType.Expense)))).ToArray();
        var sorted = query.Sort switch
        {
            "dateAsc" => selected.OrderBy(row => !row.Date.HasValue).ThenBy(row => row.Date),
            "amountAsc" => selected.OrderBy(row => !row.Amount.HasValue).ThenBy(row => row.Amount),
            "amountDesc" => selected.OrderByDescending(row => row.Amount),
            _ => selected.OrderByDescending(row => row.Date),
        };
        var page = sorted.ThenBy(row => row.Key, StringComparer.Ordinal)
            .Skip((query.Page - 1) * query.PageSize).Take(query.PageSize).ToArray();
        return Ok(new FinanceRegistryPage(id, query.Page, query.PageSize, selected.Count, limited, companies, totals, page));
    }

    private static bool AddRegistryDocuments(List<FinanceRegistryRow> rows, CaseFinanceSnapshot data,
        HashSet<int> headers, DateTime today)
    {
        var limited = false;
        foreach (var contract in data.Contracts.Values)
        {
            var status = DocumentWorkflowStatus.Defaults.FirstOrDefault(item => item.Code == contract.Status).Name;
            rows.Add(new($"contract:{contract.Id}", "contract", contract.Id, contract.SellerCompanyId ?? 0,
                FinanceDay(contract.Date), contract.Number, RegistryTitle(contract.Title, "Договор"), status, null, contract.Amount));
        }

        // A schedule can replace its header in the accrual projection. Keep that
        // header navigable but never add its face value to the schedule again.
        var balances = data.Balances.ToDictionary(balance => balance.Source.Id);
        foreach (var payment in data.Payments)
        {
            if (payment.Status == PaymentStatus.Cancelled) continue;
            var invoice = payment.DocumentKind == DocumentKind.Invoice;
            if (invoice && !headers.Contains(payment.Id))
            {
                limited = true;
                continue;
            }
            if (!Enum.IsDefined(payment.DocumentKind) || !Enum.IsDefined(payment.Type))
            {
                limited = true;
                continue;
            }
            balances.TryGetValue(payment.Id, out var balance);
            var (kind, label) = payment.DocumentKind switch
            {
                DocumentKind.Invoice => ("invoice", "Счёт"),
                DocumentKind.Accrual => ("accrual", "Начисление"),
                DocumentKind.Payment => ("payment", "Платёж"),
                _ => throw new InvalidOperationException(),
            };
            var date = invoice ? payment.LegacyAccountDate ?? payment.AccountDate ?? payment.Date
                : ResolveFinancePaymentCalendarDate(payment);
            var number = invoice ? ResolveFinanceInvoiceNumber(payment)
                : payment.PaymentOrderNumber ?? payment.LegacyAccountNumber ?? payment.Account;
            var status = balance is null ? "В составе графика" : balance.ClosedByReversal ? "Закрыт сторно"
                : ResolveFinancePaymentDisplayStatus(balance, today) switch
                {
                    PaymentStatus.Completed => "Оплачен",
                    PaymentStatus.Overdue => "Просрочен",
                    PaymentStatus.Processing => "В обработке",
                    PaymentStatus.Pending => balance.PaidAmount > 0 ? "Частично оплачен" : "Ожидает",
                    _ => null,
                };
            rows.Add(new($"{kind}:{payment.Id}", kind, payment.Id, payment.SellerCompanyId ?? 0,
                FinanceDay(date), number, RegistryTitle(payment.Description, label), status, payment.Type.ToString(),
                balance?.Amount ?? payment.Amount, balance?.PaidAmount, balance?.OutstandingAmount));
        }
        return limited;
    }

    private static FinanceReconciliation Reconcile(IEnumerable<FinanceRegistryRow> rows, string direction)
    {
        decimal accrued = 0, paid = 0, outstanding = 0, actual = 0;
        foreach (var row in rows)
        {
            if (row.Direction != direction) continue;
            if (row.Amount is not decimal amount) continue;
            if (row.Kind == "operation") actual += amount;
            else if (row.Paid is decimal settled && row.Outstanding is decimal remaining)
            {
                accrued += amount;
                paid += settled;
                outstanding += remaining;
            }
        }
        return new(accrued, paid, outstanding, actual);
    }

    private static DateOnly? FinanceDay(DateTime date) => date == default ? null : DateOnly.FromDateTime(date);

    private static bool TryFinanceDay(string? text, out DateOnly? value)
    {
        value = null;
        if (string.IsNullOrEmpty(text)) return true;
        if (!DateOnly.TryParseExact(text, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var day))
            return false;
        value = day;
        return true;
    }

    private static string RegistryTitle(string? title, string fallback)
    {
        if (string.IsNullOrWhiteSpace(title)) return fallback;
        var text = title.Trim();
        if (text[0] is not ('{' or '[')) return text;
        try
        {
            using var json = JsonDocument.Parse(text);
            return fallback;
        }
        catch (JsonException)
        {
            return text;
        }
    }

    private static string NormalizeRegistryText(string? value) => (value ?? "").Trim().ToLowerInvariant().Replace('ё', 'е');

    private static bool MatchesRegistrySearch(FinanceRegistryRow row, string search)
        => NormalizeRegistryText(row.Title).Contains(search, StringComparison.Ordinal)
            || NormalizeRegistryText(row.Number).Contains(search, StringComparison.Ordinal)
            || NormalizeRegistryText(row.Status).Contains(search, StringComparison.Ordinal)
            || NormalizeRegistryText(row.CompanyName).Contains(search, StringComparison.Ordinal);
}
