using Microsoft.EntityFrameworkCore;
using Npgsql;
using NpgsqlTypes;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;

namespace PayPlanner.Api.Tests;

internal static class TaskMigrationTestData
{
    internal static async Task InsertHistoricalTaskAsync(PaymentContext db, TaskJournalItem task)
    {
        // The current EF model can contain columns that have not been added to this historical schema.
        object dueAt = db.Database.IsNpgsql()
            ? new NpgsqlParameter("dueAt", NpgsqlDbType.Timestamp) { Value = DateTime.SpecifyKind(task.DueAt, DateTimeKind.Unspecified) }
            : task.DueAt;
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO "TaskJournalItems" ("Title", "ObjectName", "DueAt", "AssigneeUserId",
                "AssigneeName", "AuthorName", "ControlMarkedByUserName", "Status")
            VALUES ({task.Title}, {task.ObjectName}, {dueAt}, {task.AssigneeUserId},
                {task.AssigneeName}, {task.AuthorName}, {string.Empty}, {task.Status})
            """);
        task.Id = await db.Database.SqlQuery<int>($"""
            SELECT "Id" AS "Value" FROM "TaskJournalItems"
            WHERE "Title" = {task.Title} AND "ObjectName" = {task.ObjectName}
            """).SingleAsync();
    }
}
