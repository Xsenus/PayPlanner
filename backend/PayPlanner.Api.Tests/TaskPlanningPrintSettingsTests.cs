using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Notifications;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class TasksControllerTests
{
    [Theory]
    [InlineData("html")]
    [InlineData("word")]
    [InlineData("pdf")]
    public async Task PlanningPrintSettings_ChangesOnlyServiceStampOnNewExports(string format)
    {
        await using var db = await CreateContextAsync(useObjectAuditModel: false);
        var user = await CreateAdminUserAsync(db, "planning-print@fixture.local", "Admin");
        var due = new DateTime(2024, 2, 14, 12, 10, 0, DateTimeKind.Utc);
        await AddPlanningLimitTasksAsync(db, user, 1, task => task.DueAt = due);
        // Independent flags must not inherit the registry preference.
        await ReportDisplaySettings.SetAsync(db, ReportDisplaySettings.RegistryGeneratedAt, false, default);
        var pdf = new FakeInvoiceDocumentPdfService([1, 2, 3]);
        var controller = CreateController(db, new RecordingNotificationService(), user, pdf);
        var key = ReportDisplaySettings.TaskPlanningGeneratedAt;

        async Task<bool> ReadSetting()
        {
            var read = await controller.GetPlanningPrintSettings(default);
            return Assert.IsType<TasksController.PlanningPrintSettingsDto>(Assert.IsType<OkObjectResult>(read.Result).Value).ShowGeneratedAt;
        }
        async Task<string> Export()
        {
            var result = await controller.ExportPlanningReport(format, null, "all", null, null, null, null);
            var content = ReadPlanningLimitContent(Assert.IsType<FileContentResult>(result), format, pdf);
            Assert.Contains("14.02.2024", content);
            Assert.Contains("Просрочена", content);
            Assert.Contains("Фильтр:", content);
            Assert.Contains("Задач: 1.", content);
            return content;
        }
        async Task Set(bool value)
        {
            var write = await controller.UpdatePlanningPrintSettings(new(value), default);
            Assert.Equal(value, Assert.IsType<TasksController.PlanningPrintSettingsDto>(
                Assert.IsType<OkObjectResult>(write.Result).Value).ShowGeneratedAt);
        }

        Assert.True(await ReadSetting());
        var before = await Export();
        Assert.Contains("Сформировано:", before);
        Assert.False(await db.SystemSettings.AnyAsync(x => x.Key == key));
        await Set(false);
        Assert.False(await ReadSetting());
        var after = await Export();
        Assert.DoesNotContain("Сформировано:", after);
        Assert.Contains("Сформировано:", before);
        var row = await db.SystemSettings.AsNoTracking().SingleAsync(x => x.Key == key);
        var updateTime = row.UpdatedAt;
        Assert.Equal("false", row.Value);
        await Export();
        Assert.Equal(updateTime, (await db.SystemSettings.AsNoTracking().SingleAsync(x => x.Key == key)).UpdatedAt);
        await Set(true);
        Assert.True(await ReadSetting());
        Assert.Contains("Сформировано:", await Export());
        Assert.True(await ReportDisplaySettings.Hidden(db, ReportDisplaySettings.RegistryGeneratedAt).AnyAsync());
    }

    [Fact]
    public async Task PlanningPrintSettings_RefusesNonAdminsUnapprovedAdminsAndMissingValues()
    {
        await using var db = await CreateContextAsync(useObjectAuditModel: false);
        var admin = await CreateAdminUserAsync(db, "print-owner@fixture.local", "Admin");
        var plain = await CreateTaskUserAsync(db, "print-worker@fixture.local", "Employee", canEdit: true);
        var controller = CreateController(db, new RecordingNotificationService(), admin);
        Assert.IsType<BadRequestObjectResult>((await controller.UpdatePlanningPrintSettings(new(null), default)).Result);
        var worker = CreateController(db, new RecordingNotificationService(), plain);
        Assert.IsType<ForbidResult>((await worker.GetPlanningPrintSettings(default)).Result);
        Assert.IsType<ForbidResult>((await worker.UpdatePlanningPrintSettings(new(false), default)).Result);
        admin.IsApproved = false;
        await db.SaveChangesAsync();
        Assert.IsType<ForbidResult>((await controller.GetPlanningPrintSettings(default)).Result);
        Assert.IsType<ForbidResult>((await controller.UpdatePlanningPrintSettings(new(false), default)).Result);
        Assert.False(await db.SystemSettings.AnyAsync(x => x.Key == ReportDisplaySettings.TaskPlanningGeneratedAt));
    }
}
