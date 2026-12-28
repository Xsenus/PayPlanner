using System.Data;
using System.Runtime.CompilerServices;
using System.Text;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Services;

namespace PayPlanner.Api.Controllers.V2;

public partial class CasesV2Controller
{
    private const int RegistryExportBatchSize = 500;

    private enum RegistryReportFormat
    {
        Csv,
        Excel,
        Print,
    }

    private readonly record struct RegistryReportQuery(
        IQueryable<ClientCase>? Query, DataVisibilityAccess? PaymentsVisibility,
        IQueryable<ClientCaseContract>? ContractLinks, IActionResult? Error)
    {
        public RegistryReportQuery(IActionResult error) : this(null, null, null, error)
        {
        }
    }

    private struct RegistryReportTotals
    {
        public int Count { get; private set; }
        public decimal Fee { get; private set; }
        public decimal Billed { get; private set; }
        public decimal Paid { get; private set; }
        public decimal Debt { get; private set; }

        public void Add(ClientCase item, bool canViewFinance)
        {
            Count = checked(Count + 1);
            if (!canViewFinance) return;
            Fee += item.FeeAmount;
            Billed += item.IncomeTotal;
            Paid += item.IncomePaid;
            Debt += item.IncomeOutstanding;
        }
    }

    private Task<IActionResult> WriteSelectedRegistryReportAsync(
        CaseRegistrySelectionRequest request, RegistryReportFormat format, CancellationToken ct)
        => WriteRegistryReportAsync(() => ResolveSelectedRegistryExportQueryAsync(request, ct), format, ct,
            "cases-registry-selected", GetRegistryPaymentFilter(null, request.SortBy, request.SortDir));

    private async Task<RegistryReportQuery> ResolveSelectedRegistryExportQueryAsync(CaseRegistrySelectionRequest request, CancellationToken ct)
    {
        var report = await ResolveRegistryExportQueryAsync(
            clientId: null,
            legalEntityId: null,
            status: null,
            search: null,
            responsibleUserId: null,
            caseType: null,
            priority: null,
            from: null,
            to: null,
            minFee: null,
            maxFee: null,
            sortBy: request.SortBy,
            sortDir: request.SortDir,
            scope: null,
            activity: null,
            inactiveDays: null,
            refinements: null,
            ct: ct);
        if (report.Error is not null) return report;
        if (request.Ids is not { Length: >= 1 and <= CaseRegistrySelectionRequest.MaximumCases } requestedIds
            || requestedIds.Any(id => id <= 0))
        {
            return new RegistryReportQuery(BadRequest("Выберите от 1 до 500 дел с корректными идентификаторами."));
        }

        var ids = requestedIds.Distinct().ToArray();
        return report with { Query = report.Query!.Where(item => ids.Contains(item.Id)) };
    }

    internal enum RegistryFinanceAccess { None, Partial, Complete }

    private async Task<RegistryFinanceAccess> ResolveRegistryFinanceAccessAsync(DataVisibilityAccess? visibility, CancellationToken ct)
    {
        if (visibility is null || await ResolveCaseMoneyAccessAsync(ct) is not { } access)
            return RegistryFinanceAccess.None;
        return HasCompleteCasePaymentVisibility(access) ? RegistryFinanceAccess.Complete : RegistryFinanceAccess.Partial;
    }

    private async Task<IActionResult> WriteRegistryReportAsync(
        Func<Task<RegistryReportQuery>> prepare,
        RegistryReportFormat format, CancellationToken ct, string downloadName = "cases-registry",
        RegistryPaymentFilter? paymentFilter = null, string[]? printColumns = null)
    {
        FileStream? output = null;
        try
        {
            var result = await ReadRegistrySnapshotAsync(WriteSnapshotAsync, ct);
            output = null; // MVC owns the completed file once the snapshot has closed.
            return result;
        }
        finally
        {
            if (output is not null) await output.DisposeAsync();
        }

        async Task<IActionResult> WriteSnapshotAsync()
        {
            var (query, paymentsVisibility, contractLinks, error) = await prepare();
            if (error is not null) return error;

            var clock = await ResolveCaseStatusClockAsync(ct);
            var (extension, contentType) = format switch
            {
                RegistryReportFormat.Csv => ("csv", "text/csv; charset=utf-8"),
                RegistryReportFormat.Excel => ("xls", "application/vnd.ms-excel; charset=utf-8"),
                RegistryReportFormat.Print => ("html", "text/html; charset=utf-8"),
                _ => throw new ArgumentOutOfRangeException(nameof(format)),
            };
            output = CreateRegistryExportTempFile(extension);
            var rows = ReadRegistryExportRowsAsync(query!, paymentsVisibility, ct, paymentFilter, contractLinks);
            var finance = await ResolveRegistryFinanceAccessAsync(paymentsVisibility, ct);
            switch (format)
            {
                case RegistryReportFormat.Csv:
                    await WriteRegistryCsvAsync(rows, finance, clock.TimeZone, output, ct, contractLinks is not null);
                    break;
                case RegistryReportFormat.Excel:
                    await WriteRegistryExcelAsync(rows, finance, clock.NowLocal, clock.TimeZone, output, ct,
                        contractLinks is not null, await ShowRegistryGeneratedAtAsync(ct));
                    break;
                case RegistryReportFormat.Print:
                    var columns = ResolveRegistryPrintColumns(printColumns, finance, contractLinks is not null);
                    await WriteRegistryPrintHtmlAsync(rows, finance, clock.NowLocal, clock.TimeZone, output, ct,
                        await ShowRegistryGeneratedAtAsync(ct), columns: columns);
                    break;
            }

            output.Position = 0;
            if (format == RegistryReportFormat.Print) return File(output, contentType);
            var name = $"{downloadName}-{FormatUserExportTimestamp(clock.NowLocal)}.{extension}";
            return File(output, contentType, name);
        }
    }

    private async IAsyncEnumerable<ClientCase> ReadRegistryExportRowsAsync(
        IQueryable<ClientCase> query, DataVisibilityAccess? paymentsVisibility, [EnumeratorCancellation] CancellationToken ct,
        RegistryPaymentFilter? paymentFilter, IQueryable<ClientCaseContract>? contractLinks)
    {
        var registryCaseIds = query.Select(item => item.Id);
        if (paymentsVisibility is not null && paymentFilter is not null)
        {
            var selection = await ReadRegistryPaymentSelectionAsync(query, paymentsVisibility, paymentFilter, ct);
            for (var start = 0; start < selection.CaseIds.Length;)
            {
                var ids = selection.CaseIds.Skip(start).Take(RegistryExportBatchSize).ToArray();
                var rows = await LoadRegistryExportBatchAsync(query.Where(item => ids.Contains(item.Id)), paymentsVisibility, ct, registryCaseIds, contractLinks);
                foreach (var row in OrderRegistryRowsById(rows, ids)) yield return row;
                start += ids.Length;
            }
            yield break;
        }

        var offset = 0;
        while (true)
        {
            var rows = await LoadRegistryExportBatchAsync(query.Skip(offset).Take(RegistryExportBatchSize), paymentsVisibility, ct, registryCaseIds, contractLinks);
            foreach (var row in rows) yield return row;
            if (rows.Count < RegistryExportBatchSize) yield break;
            offset = checked(offset + rows.Count);
        }
    }

    private IQueryable<Payment> SelectRegistryPaymentFacts(IQueryable<Payment> query)
        => query.Select(payment => new Payment
        {
            Id = payment.Id,
            Account = payment.Account,
            AccountDate = payment.AccountDate,
            InvoiceId = payment.InvoiceId,
            SellerCompanyId = payment.SellerCompanyId ?? _db.CompanyBranches
                .Where(branch => branch.Id == payment.SellerBranchId).Select(branch => (int?)branch.LegalEntityId).FirstOrDefault(),
            LegacyAccountNumber = payment.LegacyAccountNumber,
            LegacyAccountDate = payment.LegacyAccountDate,
            Amount = payment.Amount,
            ClientCaseId = payment.ClientCaseId,
            ClientId = payment.ClientId,
            ExpenseClientId = payment.ExpenseClientId,
            DocumentKind = payment.DocumentKind,
            Date = payment.Date,
            PaidAmount = payment.PaidAmount,
            SystemNotes = payment.SystemNotes,
            Status = payment.Status,
            Type = payment.Type,
            InvoiceWorkflowStatus = payment.InvoiceWorkflowStatus,
            PlannedDate = payment.PlannedDate,
        });

    private async Task<List<Payment>> CompleteRegistryPaymentGroupsAsync(
        IQueryable<Payment> allowedPayments, List<Payment> payments, HashSet<int> batchCaseIds,
        IQueryable<int> registryCaseIds, CancellationToken ct)
    {
        // A representative invoice can only be excluded after considering its visible siblings.
        // Use the entire registry selection when related payments belong to another page or export batch.
        var invoiceRows = payments.Where(item => item.DocumentKind == DocumentKind.Invoice).ToArray();
        var modernInvoiceIds = invoiceRows.Where(item => item.InvoiceId > 0).Select(item => item.InvoiceId!.Value).Distinct().ToArray();
        var legacyRows = invoiceRows.Where(item => item.InvoiceId.GetValueOrDefault() <= 0
            && !string.IsNullOrWhiteSpace(item.LegacyAccountNumber ?? item.Account)
            && (item.ClientCaseId is null || !batchCaseIds.Contains(item.ClientCaseId.Value))).ToArray();
        if (modernInvoiceIds.Length == 0 && legacyRows.Length == 0) return payments;

        var aggregateKeys = invoiceRows.Where(item => item.InvoiceId > 0).Concat(legacyRows)
            .Select(InvoiceManagedPaymentRules.BuildAggregateKey).ToHashSet(StringComparer.OrdinalIgnoreCase);
        var legacyCases = legacyRows.Where(item => item.ClientCaseId.HasValue).Select(item => item.ClientCaseId!.Value).Distinct().ToArray();
        var legacyWithoutCase = legacyRows.Any(item => item.ClientCaseId is null);
        var legacyClients = legacyRows.Select(item => (item.Type == PaymentType.Expense ? item.ExpenseClientId ?? item.ClientId : item.ClientId) ?? 0)
            .Where(id => id > 0).Distinct().ToArray();
        var candidates = allowedPayments.Where(item =>
                (item.InvoiceId.HasValue && modernInvoiceIds.Contains(item.InvoiceId.Value))
                || ((item.InvoiceId == null || item.InvoiceId <= 0)
                    && legacyClients.Contains((item.Type == PaymentType.Expense ? item.ExpenseClientId ?? item.ClientId : item.ClientId) ?? 0)
                    && (item.ClientCaseId.HasValue ? legacyCases.Contains(item.ClientCaseId.Value) : legacyWithoutCase)
                    && !string.IsNullOrEmpty(item.LegacyAccountNumber ?? item.Account)))
            .Where(item => (item.ClientCaseId.HasValue && registryCaseIds.Contains(item.ClientCaseId.Value))
                || item.InvoiceClientCases.Any(link => registryCaseIds.Contains(link.ClientCaseId)));

        var knownIds = payments.Select(item => item.Id).ToHashSet();
        var classification = new List<Payment>(payments);
        await foreach (var candidate in SelectRegistryPaymentFacts(candidates).AsAsyncEnumerable().WithCancellation(ct))
        {
            if (aggregateKeys.Contains(InvoiceManagedPaymentRules.BuildAggregateKey(candidate)) && knownIds.Add(candidate.Id))
                classification.Add(candidate);
        }
        return classification;
    }

    private static FileStream CreateRegistryExportTempFile(string extension)
    {
        var options = new FileStreamOptions
        {
            Mode = FileMode.CreateNew,
            Access = FileAccess.ReadWrite,
            Share = FileShare.None,
            Options = FileOptions.Asynchronous | FileOptions.SequentialScan | FileOptions.DeleteOnClose,
        };
        if (!OperatingSystem.IsWindows()) options.UnixCreateMode = UnixFileMode.UserRead | UnixFileMode.UserWrite;
        return new FileStream(GetRegistryExportTempPath(extension), options);
    }

    private static string GetRegistryExportTempPath(string extension)
        => Path.Combine(Path.GetTempPath(), $"pp_case_registry_{Guid.NewGuid():N}.{extension}");

    private static async Task WriteRegistryCsvAsync(IAsyncEnumerable<ClientCase> cases,
        RegistryFinanceAccess finance, TimeZoneInfo timeZone, Stream output, CancellationToken ct, bool includeContracts)
    {
        await using var writer = new StreamWriter(output, Encoding.UTF8, bufferSize: 8192, leaveOpen: true);
        await using var rows = cases.GetAsyncEnumerator(ct);
        var hasRow = await rows.MoveNextAsync();
        var canViewFinance = finance != RegistryFinanceAccess.None;
        var hasPartialFinance = hasRow && finance == RegistryFinanceAccess.Partial;
        var header = BuildRegistryTableColumns(canViewFinance, hasPartialFinance, includeContracts);
        await writer.WriteAsync(string.Join(';', header.Select(CsvCell)).AsMemory(), ct);
        while (hasRow)
        {
            await writer.WriteAsync("\n".AsMemory(), ct);
            var values = BuildRegistryTableRow(rows.Current, timeZone, canViewFinance, includeContracts);
            await writer.WriteAsync(string.Join(';', values.Select(CsvCell)).AsMemory(), ct);
            hasRow = await rows.MoveNextAsync();
        }
        await writer.FlushAsync(ct);
    }

    private async Task<T> ReadRegistrySnapshotAsync<T>(Func<Task<T>> read, CancellationToken ct)
    {
        // Counted offsets share one view of the ordered records and their access rules.
        if (!_db.Database.IsSqlite())
        {
            await using var snapshot = await _db.Database.BeginTransactionAsync(IsolationLevel.RepeatableRead, ct);
            return await read();
        }

        var connection = (SqliteConnection)_db.Database.GetDbConnection();
        var openHere = connection.State != ConnectionState.Open;
        if (openHere) await _db.Database.OpenConnectionAsync(ct);
        try
        {
            ct.ThrowIfCancellationRequested();
            // A deferred SQLite reader leaves the writer lock available until the query starts.
            await using var snapshot = connection.BeginTransaction(deferred: true);
            await using var enlistment = await _db.Database.UseTransactionAsync(snapshot, ct)
                ?? throw new InvalidOperationException("Could not enlist the registry read snapshot.");
            return await read();
        }
        finally
        {
            if (openHere) await _db.Database.CloseConnectionAsync();
        }
    }

    private static List<string?> BuildRegistryTableColumns(bool canViewFinance, bool hasPartialFinance, bool includeContracts)
    {
        var header = new List<string?>
        {
            "№ дела",
            "Название",
            "Клиент/юр. лицо",
            "Ответственный",
            "Статус",
            "Тип",
            "Этап",
            "Создано",
            "Начало",
            "Срок",
            "Открытые задачи",
            "Просроченные задачи",
            "Выполненные задачи",
            "Прогресс",
            "Последняя активность",
            "Следующий автоконтроль",
            "Причина исключения",
            "Просмотр ответственным",
            "Активность подтвердил",
            "Приоритет",
            "Суд",
            "№ в суде",
            "Заседание",
        };
        if (canViewFinance)
        {
            header.InsertRange(15, hasPartialFinance
                ? ["Гонорар", "Счета (доступные)", "Оплачено (доступные платежи)", "Долг (расчёт по доступным платежам)"]
                : ["Гонорар", "Счета", "Оплачено", "Долг"]);
        }

        if (includeContracts) header.Add("Доступные договоры");
        return header;
    }

    private static List<string?> BuildRegistryTableRow(ClientCase item, TimeZoneInfo timeZone, bool canViewFinance, bool includeContracts)
    {
        var values = new List<string?>
        {
            item.CaseNumber,
            item.Title,
            GetOwnerName(item),
            GetResponsibleName(item),
            GetCaseStatusLabel(item.Status),
            item.CaseType,
            item.Stage,
            FormatRuDate(item.CreatedAt),
            FormatRuDate(item.StartDate),
            FormatRuDate(item.DueDate),
            FormatTaskSummaryValue(item, item.OpenTaskCount),
            FormatTaskSummaryValue(item, item.OverdueTaskCount),
            FormatTaskSummaryValue(item, item.CompletedTaskCount),
            FormatTaskSummaryValue(item, item.TaskProgressPercent, true),
            FormatRuDateTime(GetLatestCaseActivityAt(item), timeZone),
            FormatRuDateTime(item.NextInactivityControlAt, timeZone),
            item.InactivityControlExclusionReason,
            FormatRuDateTime(item.LastViewedByResponsibleAt ?? item.LastViewedAt, timeZone),
            item.ActivityConfirmedByUserName,
            GetPriorityLabel(item.Priority),
            item.CourtName,
            item.CourtCaseNumber,
            FormatRuDateTime(item.NextHearingAt, timeZone),
        };
        if (canViewFinance)
        {
            values.InsertRange(15, [
                FormatMoney(item.FeeAmount),
                FormatMoney(item.IncomeTotal),
                FormatMoney(item.IncomePaid),
                FormatMoney(item.IncomeOutstanding),
            ]);
        }

        if (includeContracts) values.Add(string.Join(", ", item.RegistryContractNumbers ?? []));
        return values;
    }
}
