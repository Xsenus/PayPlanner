using Microsoft.AspNetCore.Mvc;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;
using Xunit;

namespace PayPlanner.Api.Tests;

internal static class ContractorBalanceCases
{
    public static async Task VerifyPeriodAsync(
        PaymentContext db, User contractor, User author, int count,
        Func<DateOnly?, DateOnly?, Task<ActionResult<ContractorBalanceDto>>> read)
    {
        var due = new DateTime(2026, 6, 15);
        var day = DateOnly.FromDateTime(due);
        TaskJournalItem TaskFor(User assignee, DateTime? date) => new()
        {
            Title = "Задача",
            Status = "done",
            AssigneeUserId = assignee.Id,
            AssigneeName = assignee.FullName,
            AuthorUserId = author.Id,
            AuthorName = author.FullName,
            DueAt = due,
            ContractorPaymentEnabled = true,
            ContractorPaymentAmount = 10.25m,
            ContractorPaymentDueDate = date,
        };
        var tasks = Enumerable.Range(1, count).Select(_ => TaskFor(contractor, due)).ToArray();
        var previous = TaskFor(contractor, null);
        previous.ContractorPaymentOnResult = true;
        previous.ContractorPayment = new Payment
        {
            Type = PaymentType.Expense,
            Date = due.AddDays(-1),
            PlannedDate = due.AddDays(-1),
            Amount = 10.25m,
            PaidAmount = 3.01m,
            Status = PaymentStatus.Processing,
        };
        var waiting = TaskFor(contractor, null);
        waiting.Status = "new";
        waiting.ContractorPaymentOnResult = true;
        db.TaskJournalItems.AddRange(tasks);
        db.TaskJournalItems.AddRange(previous, waiting, TaskFor(author, due), TaskFor(contractor, due.AddDays(1)));
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        async Task<ContractorBalanceDto> Balance(DateOnly? start, DateOnly? end)
            => Assert.IsType<ContractorBalanceDto>(Assert.IsType<OkObjectResult>((await read(start, end)).Result).Value);

        var result = await Balance(day, day);
        Assert.Equal(count > 200, result.Truncated);
        Assert.Equal(2050m, result.OwedToMe);
        Assert.Equal(tasks.OrderByDescending(task => task.Id).Take(200).Select(task => task.Id),
            result.Queue.Select(item => item.TaskId));
        Assert.Empty(result.Paid);

        var old = await Balance(null, day.AddDays(-1));
        Assert.False(old.Truncated);
        Assert.Equal(previous.Id, Assert.Single(old.Queue).TaskId);
        Assert.Equal(previous.Id, Assert.Single(old.Paid).TaskId);
        Assert.Equal(7.24m, old.OwedToMe);
        Assert.Equal(3.01m, old.PaidToMe);
        Assert.Single((await Balance(day.AddDays(1), null)).Queue);
        Assert.IsType<BadRequestObjectResult>((await read(day.AddDays(1), day)).Result);
    }
}
