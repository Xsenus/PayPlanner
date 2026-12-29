using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Filters;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;

namespace PayPlanner.Api.Controllers.V2;

[ApiController]
[Route("api/v2/stats")]
[Authorize]
[RequireSectionPermission(RolePermissionCatalog.Payments)]
public class StatsV2Controller : ControllerBase
{
    private readonly StatsSummaryService _svc;
    private readonly PaymentContext _db;

    public StatsV2Controller(StatsSummaryService svc, PaymentContext db)
    {
        _svc = svc;
        _db = db;
    }

    // Optional filterScope selects the matching table's search and date semantics.
    // Requests without it keep the original summary filters.
    [HttpGet("summary")]
    public async Task<IActionResult> Summary(
        [FromQuery] int? clientId,
        [FromQuery] int? caseId,
        [FromQuery] DateTime? from,
        [FromQuery] DateTime? to,
        [FromQuery] string? period,
        [FromQuery] PaymentType? type,
        [FromQuery] PaymentStatus? status,
        [FromQuery] string? q,
        [FromQuery] string? clientRole,
        CancellationToken ct,
        [FromQuery] int? contractId = null,
        [FromQuery] int? invoiceId = null,
        [FromQuery] int? actId = null,
        [FromQuery] string? filterScope = null,
        [FromQuery] bool partialOnly = false)
    {
        var visibility = await _db.ResolveDataVisibilityAsync(User, RolePermissionCatalog.Payments, ct);
        if (visibility is null)
        {
            return Forbid();
        }

        filterScope = string.IsNullOrWhiteSpace(filterScope) ? null : filterScope.Trim().ToLowerInvariant();
        if (filterScope is not (null or "calendar" or "payments"))
        {
            return BadRequest(new { message = "Неизвестный источник фильтров платежей." });
        }

        var timeZone = await CalendarTimeZoneHelper.ResolveUserTimeZoneAsync(_db, User.GetUserId(), ct);
        var res = await _svc.GetAsync(clientId, caseId, from, to, period, type, status, q, clientRole, visibility, ct,
            timeZone.Id, contractId: contractId, invoiceId: invoiceId, actId: actId, filterScope: filterScope, partialOnly: partialOnly);
        return Ok(res);
    }

    // Опционально: диапазон по месяцам (если фронт вызывает /v2/stats/months)
    [HttpGet("months")]
    public async Task<IActionResult> Months(
        [FromQuery] int startYear,
        [FromQuery] int startMonth,
        [FromQuery] int endYear,
        [FromQuery] int endMonth,
        CancellationToken ct = default)
    {
        var visibility = await _db.ResolveDataVisibilityAsync(User, RolePermissionCatalog.Payments, ct);
        if (visibility is null)
        {
            return Forbid();
        }

        var start = new DateTime(startYear, startMonth, 1);
        var end = new DateTime(endYear, endMonth, 1);
        if (end < start) (start, end) = (end, start);

        var items = new List<object>();
        for (var d = start; d <= end; d = d.AddMonths(1))
        {
            var mStart = new DateTime(d.Year, d.Month, 1);
            var mEnd = mStart.AddMonths(1).AddDays(-1);

            var payments = await _db.Payments
                .ApplyPaymentVisibility(visibility)
                .Where(p => p.Date >= mStart && p.Date <= mEnd)
                .AsNoTracking()
                .ToListAsync(ct);

            var income = payments.Where(p => p.Type == PaymentType.Income).Sum(p => p.PaidAmount);
            var expense = payments.Where(p => p.Type == PaymentType.Expense).Sum(p => p.PaidAmount);
            var profit = income - expense;

            var completed = payments.Count(p => p.Status == PaymentStatus.Completed);
            var pending = payments.Count(p => p.Status == PaymentStatus.Pending && p.OutstandingAmount > 0m);
            var overdue = payments.Count(p => p.Status == PaymentStatus.Overdue && p.OutstandingAmount > 0m);
            var total = payments.Count;
            var completionRate = total > 0 ? Math.Round((double)completed / total * 100, 1) : 0;

            var completedAmount = payments.Where(p => p.Status == PaymentStatus.Completed).Sum(p => p.PaidAmount);
            var pendingAmount = payments.Where(p => p.Status == PaymentStatus.Pending).Sum(p => p.OutstandingAmount);
            var overdueAmount = payments.Where(p => p.Status == PaymentStatus.Overdue).Sum(p => p.OutstandingAmount);

            items.Add(new
            {
                year = d.Year,
                month = d.Month,
                period = $"{d.Year:D4}-{d.Month:D2}",
                income,
                expense,
                profit,
                completionRate,
                counts = new { completed, pending, overdue, total },
                completedAmount,
                pendingAmount,
                overdueAmount
            });
        }

        return Ok(new
        {
            isPartial = !visibility.SeesAll,
            start = new { year = start.Year, month = start.Month },
            end = new { year = end.Year, month = end.Month },
            items
        });
    }
}
