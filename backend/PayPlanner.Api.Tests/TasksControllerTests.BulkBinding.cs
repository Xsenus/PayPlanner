using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Services;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class TasksControllerTests
{
    private static BulkUpdateTaskJournalItemsRequest BulkJournalRequest(params TaskJournalItem[] tasks)
        => new()
        {
            Ids = tasks.Select(task => task.Id).ToList(),
            ExpectedUpdatedAtById = tasks.ToDictionary(task => task.Id, ApprovalVersion),
        };

    [Fact]
    public async Task BulkJournal_ChangesAuthorAndCase_RoutesDeadlinesChatAndHistoryForEachTask()
    {
        await using var db = await CreateContextAsync();
        var admin = await CreateAdminUserAsync(db, "admin@example.test", "Администратор");
        var old = await CreateAdminUserAsync(db, "old@example.test", "Автор");
        var next = await CreateAdminUserAsync(db, "next@example.test", "Новый постановщик");
        var worker = await CreateTaskUserAsync(db, "worker@example.test", "Исполнитель", canEdit: true);
        var company = await CreateLegalEntityAsync(db, "Прежняя компания");
        var oldCase = await CreateLegalEntityCaseAsync(db, company.Id, "Прежнее дело");
        var client = await CreateClientAsync(db, "Новый клиент");
        var matter = await CreateCaseAsync(db, client.Id, "Новое дело");
        var first = await CreateTaskAsync(db, old.Id, null, worker.Id);
        var second = await CreateTaskAsync(db, old.Id, null, worker.Id, oldCase.Id, legalEntityId: company.Id,
            tagsJson: """["case-deadline","case-deadline:old","Срочно"]""", updatedAt: DateTime.UtcNow.AddHours(-2));
        second.ClientBillingClassification = TaskClientBillingClassification.Internal;
        var initialDecision = second.BillingDecisionAt = DateTime.UtcNow.AddDays(-1);
        db.TaskJournalDeadlineChangeRequests.Add(new TaskJournalDeadlineChangeRequest
        {
            TaskJournalItemId = first.Id,
            RequestedByUserId = worker.Id,
            RequestedByName = worker.FullName,
            ReviewerUserId = old.Id,
            ReviewerName = old.FullName,
            CurrentDueAt = first.DueAt,
            RequestedDueAt = first.DueAt.AddDays(1),
            Reason = "Нужен день",
            Status = "pending",
        });
        db.InternalChatThreads.Add(new InternalChatThread
        {
            Kind = InternalChatThreadKinds.Task,
            Name = first.Title,
            TaskJournalItemId = first.Id,
            CreatedByUserId = old.Id,
            Members = [new InternalChatMember { UserId = old.Id, Role = "owner" },
                new InternalChatMember { UserId = worker.Id }, new InternalChatMember { UserId = admin.Id, Role = "guest" }],
        });
        await db.SaveChangesAsync();
        var request = BulkJournalRequest(first, second);
        request.AuthorUserId = next.Id;
        request.ClientId = client.Id;
        request.ClientCaseId = matter.Id;
        request.ClientBillingClassification = TaskClientBillingClassification.Billable;
        request.Priority = "high";
        db.ChangeTracker.Clear();
        var notifications = new RecordingNotificationService();
        var controller = CreateController(db, notifications, admin);
        var response = await controller.BulkUpdateTasks(request, default);
        Assert.Equal(2, GetAnonymousInt(Assert.IsType<OkObjectResult>(response.Result).Value, "updated"));
        var tasks = await db.TaskJournalItems.AsNoTracking().OrderBy(task => task.Id).ToArrayAsync();
        Assert.All(tasks, task =>
        {
            Assert.Equal(next.Id, task.AuthorUserId);
            Assert.Equal(next.FullName, task.AuthorName);
            Assert.Equal(client.Id, task.ClientId);
            Assert.Null(task.LegalEntityId);
            Assert.Equal(matter.Id, task.ClientCaseId);
            Assert.Equal("Новый клиент - Новое дело", task.ObjectName);
            Assert.Equal("high", task.Priority);
            Assert.Equal(worker.Id, task.AssigneeUserId);
        });
        Assert.Equal(TaskClientBillingClassification.Billable, tasks[0].ClientBillingClassification);
        Assert.NotNull(tasks[0].BillingDecisionAt);
        Assert.Equal(TaskClientBillingClassification.Internal, tasks[1].ClientBillingClassification);
        Assert.Equal(initialDecision, tasks[1].BillingDecisionAt);
        Assert.Equal(new[] { "Срочно" }, System.Text.Json.JsonSerializer.Deserialize<string[]>(tasks[1].TagsJson));
        var reviewer = await db.TaskJournalDeadlineChangeRequests.AsNoTracking().SingleAsync();
        Assert.Equal(next.Id, reviewer.ReviewerUserId);
        Assert.Equal(next.FullName, reviewer.ReviewerName);
        var members = await db.InternalChatMembers.AsNoTracking().ToDictionaryAsync(member => member.UserId);
        Assert.False(members[old.Id].IsActive);
        Assert.True(members[next.Id].IsActive);
        Assert.Equal("owner", members[next.Id].Role);
        Assert.Equal("guest", members[admin.Id].Role);
        Assert.True(members[worker.Id].IsActive);
        Assert.Equal(2, await db.TaskJournalComments.CountAsync(item => item.Kind == "system"
            && item.Text.Contains("Постановщик") && item.Text.Contains("Клиент/дело") && item.Text.Contains("Новое дело")));
        Assert.Equal(2, notifications.ChangedTasks.Count);
        Assert.All(notifications.ChangedTasks, change => Assert.Contains(old.Id, change.AdditionalRecipientUserIds));

        request.ExpectedUpdatedAtById = tasks.ToDictionary(task => task.Id, ApprovalVersion);
        var repeat = await controller.BulkUpdateTasks(request, default);
        Assert.Equal(0, GetAnonymousInt(Assert.IsType<OkObjectResult>(repeat.Result).Value, "updated"));
        Assert.Equal(2, notifications.ChangedTasks.Count);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task BulkJournal_ClientOnlyRemovesCaseAndPreservesExistingBilling(bool company)
    {
        await using var db = await CreateContextAsync();
        var author = await CreateAdminUserAsync(db, "author@example.test", "Автор");
        var client = await CreateClientAsync(db, "Клиент");
        var legal = await CreateLegalEntityAsync(db, "Компания");
        var matter = await CreateCaseAsync(db, client.Id, "Дело");
        var linked = await CreateTaskAsync(db, author.Id, client.Id, author.Id, matter.Id);
        var unlinked = await CreateTaskAsync(db, author.Id, null, author.Id);
        var request = BulkJournalRequest(linked, unlinked);
        request.ClientId = company ? null : client.Id;
        request.LegalEntityId = company ? legal.Id : null;
        request.ClientBillingClassification = TaskClientBillingClassification.Internal;
        var controller = CreateController(db, new RecordingNotificationService(), author);
        var result = await controller.BulkUpdateTasks(request, default);
        Assert.Equal(2, GetAnonymousInt(Assert.IsType<OkObjectResult>(result.Result).Value, "updated"));
        var tasks = await db.TaskJournalItems.AsNoTracking().OrderBy(task => task.Id).ToArrayAsync();
        Assert.All(tasks, task =>
        {
            Assert.Equal(request.ClientId, task.ClientId);
            Assert.Equal(request.LegalEntityId, task.LegalEntityId);
            Assert.Null(task.ClientCaseId);
            Assert.Equal(company ? legal.ShortName : client.Name, task.ObjectName);
            Assert.Equal(author.Id, task.AuthorUserId);
        });
        Assert.Equal(TaskClientBillingClassification.Legacy, tasks[0].ClientBillingClassification);
        Assert.Null(tasks[0].BillingDecisionAt);
        Assert.Equal(TaskClientBillingClassification.Internal, tasks[1].ClientBillingClassification);
        Assert.NotNull(tasks[1].BillingDecisionAt);
    }

    [Fact]
    public async Task BulkJournal_AuthorOnlyPreservesInvoicedClientAndCase()
    {
        await using var db = await CreateContextAsync();
        var admin = await CreateAdminUserAsync(db, "admin@example.test", "Администратор");
        var next = await CreateAdminUserAsync(db, "next@example.test", "Новый постановщик");
        var client = await CreateClientAsync(db, "Клиент");
        var matter = await CreateCaseAsync(db, client.Id, "Дело");
        var task = await CreateTaskAsync(db, admin.Id, client.Id, admin.Id, matter.Id);
        task.ClientBillingClassification = TaskClientBillingClassification.Billable;
        task.BillingInvoice = new Payment { Account = "INV-2", DocumentKind = DocumentKind.Invoice, Date = DateTime.UtcNow.Date };
        await db.SaveChangesAsync();
        var request = BulkJournalRequest(task);
        request.AuthorUserId = next.Id;
        db.ChangeTracker.Clear();
        var controller = CreateController(db, new RecordingNotificationService(), admin);
        Assert.IsType<OkObjectResult>((await controller.BulkUpdateTasks(request, default)).Result);
        var stored = await db.TaskJournalItems.AsNoTracking().SingleAsync();
        Assert.Equal(next.Id, stored.AuthorUserId);
        Assert.Equal(client.Id, stored.ClientId);
        Assert.Equal(matter.Id, stored.ClientCaseId);
        Assert.Equal(task.BillingInvoiceId, stored.BillingInvoiceId);
        Assert.Equal(TaskClientBillingClassification.Billable, stored.ClientBillingClassification);
    }

    [Theory]
    [InlineData("invoice")]
    [InlineData("contract")]
    [InlineData("snapshot")]
    [InlineData("payout")]
    [InlineData("legacyPayout")]
    [InlineData("scheduledPayout")]
    [InlineData("billableWithoutCase")]
    public async Task BulkJournal_OneProtectedTaskRejectsAllChanges(string reason)
    {
        await using var db = await CreateContextAsync();
        var admin = await CreateAdminUserAsync(db, "admin@example.test", "Администратор");
        var other = await CreateAdminUserAsync(db, "author@example.test", "Автор");
        var client = await CreateClientAsync(db, "Клиент");
        var target = await CreateClientAsync(db, "Другой клиент");
        var matter = await CreateCaseAsync(db, client.Id, "Дело");
        var first = await CreateTaskAsync(db, other.Id, client.Id, admin.Id, matter.Id);
        var second = await CreateTaskAsync(db, other.Id, client.Id, admin.Id, matter.Id);
        switch (reason)
        {
            case "invoice":
                second.BillingInvoice = new Payment { Account = "INV-1", DocumentKind = DocumentKind.Invoice, Date = DateTime.UtcNow.Date };
                break;
            case "contract":
                second.BillingContract = new Contract { Number = "C-1", Date = DateTime.UtcNow.Date };
                break;
            case "snapshot":
                second.BillingModeSnapshot = ContractBillingMode.Actual;
                break;
            case "payout":
                second.ContractorPayment = new Payment { Account = "PAY-1", Type = PaymentType.Expense, Date = DateTime.UtcNow.Date };
                break;
            case "legacyPayout":
                db.Payments.Add(new Payment
                {
                    Account = "PAY-2",
                    Type = PaymentType.Expense,
                    Date = DateTime.UtcNow.Date,
                    SystemNotes = TaskContractorPaymentBackfillService.BuildContractorPaymentMarker(second.Id),
                });
                break;
            case "scheduledPayout":
                second.ContractorPaymentEnabled = true;
                second.ContractorPaymentOnResult = true;
                break;
            case "billableWithoutCase":
                second.ClientBillingClassification = TaskClientBillingClassification.Billable;
                break;
        }
        await db.SaveChangesAsync();
        var request = BulkJournalRequest(first, second);
        request.AuthorUserId = admin.Id;
        request.ClientId = target.Id;
        request.Priority = "urgent";
        db.ChangeTracker.Clear();
        var notifications = new RecordingNotificationService();
        var result = await CreateController(db, notifications, admin).BulkUpdateTasks(request, default);
        Assert.IsType<BadRequestObjectResult>(result.Result);
        Assert.False(db.ChangeTracker.HasChanges());
        Assert.All(await db.TaskJournalItems.AsNoTracking().ToListAsync(), task =>
        {
            Assert.Equal(client.Id, task.ClientId);
            Assert.Equal(matter.Id, task.ClientCaseId);
            Assert.Equal(other.Id, task.AuthorUserId);
            Assert.Equal("normal", task.Priority);
        });
        Assert.Empty(await db.TaskJournalComments.ToArrayAsync());
        Assert.Empty(notifications.ChangedTasks);
    }

    [Theory]
    [InlineData(ContractBillingMode.Fixed, TaskClientBillingClassification.Internal, true)]
    [InlineData(ContractBillingMode.Actual, TaskClientBillingClassification.Internal, true)]
    [InlineData(ContractBillingMode.Fixed, TaskClientBillingClassification.Internal, false)]
    [InlineData(ContractBillingMode.Actual, TaskClientBillingClassification.Internal, false)]
    [InlineData(ContractBillingMode.Fixed, TaskClientBillingClassification.Billable, true)]
    [InlineData(ContractBillingMode.Actual, TaskClientBillingClassification.Billable, true)]
    public async Task BulkJournal_FirstBindingRequiresContractChoiceOnlyForBillableWork(string mode, string classification, bool withCase)
    {
        await using var db = await CreateContextAsync();
        var admin = await CreateAdminUserAsync(db, "admin@example.test", "Администратор");
        var client = await CreateClientAsync(db, "Клиент");
        var matter = await CreateCaseAsync(db, client.Id, "Дело");
        db.ClientContracts.Add(new ClientContract
        {
            ClientId = client.Id,
            Contract = new Contract
            {
                Number = "C-11",
                Status = ContractStatus.Concluded,
                Date = DateTime.UtcNow.Date.AddDays(-2),
                BillingMode = mode,
            },
        });
        var task = await CreateTaskAsync(db, admin.Id, null, admin.Id);
        task.ClientBillingClassification = TaskClientBillingClassification.Internal;
        await db.SaveChangesAsync();
        var request = BulkJournalRequest(task);
        request.ClientId = client.Id;
        request.ClientCaseId = withCase ? matter.Id : null;
        request.ClientBillingClassification = classification;
        request.Priority = "urgent";
        db.ChangeTracker.Clear();
        var controller = CreateController(db, new RecordingNotificationService(), admin);
        var result = await controller.BulkUpdateTasks(request, default);
        var stored = await db.TaskJournalItems.AsNoTracking().SingleAsync();
        Assert.Null(stored.BillingContractId);
        Assert.Null(stored.BillingModeSnapshot);
        Assert.Equal(TaskClientBillingClassification.Internal, stored.ClientBillingClassification);
        if (classification == TaskClientBillingClassification.Billable)
        {
            var error = Assert.IsType<BadRequestObjectResult>(result.Result);
            Assert.Contains("выберите действующий договор", error.Value?.ToString());
            Assert.Null(stored.ClientId);
            Assert.Null(stored.ClientCaseId);
            Assert.Null(stored.BillingDecisionAt);
            Assert.Equal("normal", stored.Priority);
            return;
        }

        Assert.Equal(1, GetAnonymousInt(Assert.IsType<OkObjectResult>(result.Result).Value, "updated"));
        Assert.Equal(client.Id, stored.ClientId);
        Assert.Equal(withCase ? matter.Id : (int?)null, stored.ClientCaseId);
        Assert.Null(stored.BillingInvoiceId);
        Assert.Null(stored.ContractorPaymentId);
        Assert.True(await db.TaskJournalComments.AnyAsync(item => item.Kind == "system" && item.Text.Contains("Клиент/дело")));
        Assert.NotNull(stored.BillingDecisionAt);
        Assert.Equal("urgent", stored.Priority);
    }

    [Theory]
    [InlineData("caseOnly")]
    [InlineData("wrongClient")]
    [InlineData("bothOwners")]
    [InlineData("missingClient")]
    [InlineData("missingCase")]
    [InlineData("missingDecision")]
    [InlineData("billableNoCase")]
    [InlineData("unknownDecision")]
    [InlineData("disabledAuthor")]
    [InlineData("unapprovedAuthor")]
    [InlineData("missingVersion")]
    [InlineData("badVersion")]
    [InlineData("staleVersion")]
    [InlineData("tooMany")]
    [InlineData("mixedBilling")]
    public async Task BulkJournal_InvalidTargetOrVersionCannotApplyEvenThePriority(string reason)
    {
        await using var db = await CreateContextAsync();
        var admin = await CreateAdminUserAsync(db, "admin@example.test", "Администратор");
        var other = await CreateAdminUserAsync(db, "other@example.test", "Другой сотрудник");
        var client = await CreateClientAsync(db, "Клиент");
        var matter = await CreateCaseAsync(db, client.Id, "Дело");
        var task = await CreateTaskAsync(db, admin.Id, null, admin.Id, updatedAt: DateTime.UtcNow.AddHours(-2));
        // CreateTaskAsync sets the historical timestamp with ExecuteUpdate, outside the change tracker.
        await db.Entry(task).ReloadAsync();
        var request = BulkJournalRequest(task);
        request.Priority = "urgent";
        request.ClientId = client.Id;
        request.ClientCaseId = matter.Id;
        request.ClientBillingClassification = TaskClientBillingClassification.Internal;
        switch (reason)
        {
            case "caseOnly": request.ClientId = null; break;
            case "wrongClient": request.ClientId = (await CreateClientAsync(db, "Другой клиент")).Id; break;
            case "bothOwners": request.LegalEntityId = (await CreateLegalEntityAsync(db, "Компания")).Id; break;
            case "missingClient": request.ClientId = int.MaxValue; break;
            case "missingCase": request.ClientCaseId = int.MaxValue; break;
            case "missingDecision": request.ClientBillingClassification = null; break;
            case "billableNoCase":
                request.ClientBillingClassification = TaskClientBillingClassification.Billable;
                request.ClientCaseId = null;
                break;
            case "unknownDecision": request.ClientBillingClassification = "legacy"; break;
            case "disabledAuthor": request.AuthorUserId = other.Id; other.IsActive = false; break;
            case "unapprovedAuthor": request.AuthorUserId = other.Id; other.IsApproved = false; break;
            case "missingVersion": request.ExpectedUpdatedAtById = null; break;
            case "badVersion": request.ExpectedUpdatedAtById![task.Id] = "yesterday"; break;
            case "staleVersion": request.ExpectedUpdatedAtById![task.Id] = null; break;
            case "tooMany": request.Ids = Enumerable.Range(1, 501).ToList(); break;
            case "mixedBilling": request.BillingClassification = TaskClientBillingClassification.Internal; break;
        }
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var controller = CreateController(db, new RecordingNotificationService(), admin);
        var result = await controller.BulkUpdateTasks(request, default);
        if (reason == "staleVersion") Assert.IsType<ConflictObjectResult>(result.Result);
        else Assert.IsType<BadRequestObjectResult>(result.Result);
        if (reason == "mixedBilling")
            Assert.IsType<BadRequestObjectResult>((await controller.PreviewTaskBilling(request, default)).Result);
        var stored = await db.TaskJournalItems.AsNoTracking().SingleAsync();
        Assert.Equal("normal", stored.Priority);
        Assert.Null(stored.ClientId);
        Assert.Equal(admin.Id, stored.AuthorUserId);
        Assert.Null(stored.BillingDecisionAt);
    }

    [Theory]
    [InlineData("author")]
    [InlineData("executor")]
    [InlineData("hiddenTask")]
    [InlineData("hiddenClient")]
    [InlineData("hiddenCase")]
    [InlineData("allowed")]
    public async Task BulkJournal_EnforcesTaskAndTargetAccess(string scenario)
    {
        await using var db = await CreateContextAsync();
        var actor = await CreateTaskUserAsync(db, "actor@example.test", "Сотрудник", canEdit: true, canEditOthers: true);
        var admin = await CreateAdminUserAsync(db, "other@example.test", "Другой сотрудник");
        db.RolePermissions.AddRange(
            new RolePermission { RoleId = actor.RoleId, Section = RolePermissionCatalog.Clients, CanView = true, ViewScope = DataVisibilityScope.Own },
            new RolePermission { RoleId = actor.RoleId, Section = RolePermissionCatalog.Cases, CanView = true, ViewScope = DataVisibilityScope.Own });
        var client = await CreateClientAsync(db, "Клиент");
        client.ResponsibleUserId = scenario == "hiddenClient" ? admin.Id : actor.Id;
        var matter = await CreateCaseAsync(db, client.Id, "Дело");
        matter.IsHiddenFromExecutor = scenario == "hiddenCase";
        var own = await CreateTaskAsync(db, actor.Id, null, actor.Id);
        var other = await CreateTaskAsync(db, admin.Id, null, scenario == "hiddenTask" ? admin.Id : actor.Id);
        var request = scenario is "executor" or "hiddenTask" ? BulkJournalRequest(own, other) : BulkJournalRequest(own);
        if (scenario == "author") request.AuthorUserId = admin.Id;
        request.ClientId = client.Id;
        request.ClientCaseId = matter.Id;
        request.ClientBillingClassification = TaskClientBillingClassification.Internal;
        db.ChangeTracker.Clear();
        var controller = CreateController(db, new RecordingNotificationService(), actor);
        var result = await controller.BulkUpdateTasks(request, default);
        if (scenario == "allowed")
        {
            Assert.IsType<OkObjectResult>(result.Result);
            Assert.Equal(matter.Id, (await db.TaskJournalItems.AsNoTracking().SingleAsync(task => task.Id == own.Id)).ClientCaseId);
            return;
        }
        if (scenario is "hiddenClient" or "hiddenCase") Assert.IsType<BadRequestObjectResult>(result.Result);
        else Assert.IsType<ForbidResult>(result.Result);
        Assert.False(await db.TaskJournalItems.AnyAsync(task => task.ClientId.HasValue));
        Assert.Empty(await db.TaskJournalComments.ToArrayAsync());
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(true, false)]
    [InlineData(true, true)]
    public async Task BulkJournal_SavesAuthorExecutorAndDeadlineInOneOperation(bool multiple, bool samePerson)
    {
        await using var db = await CreateContextAsync();
        var admin = await CreateAdminUserAsync(db, "admin@example.test", "Администратор");
        var old = await CreateTaskUserAsync(db, "old@example.test", "Прежний исполнитель", canEdit: true);
        var author = await CreateAdminUserAsync(db, "author@example.test", "Постановщик");
        var worker = samePerson ? author : await CreateTaskUserAsync(db, "worker@example.test", "Исполнитель", canEdit: true);
        var tasks = new List<TaskJournalItem> { await CreateTaskAsync(db, admin.Id, null, old.Id) };
        if (multiple) tasks.Add(await CreateTaskAsync(db, admin.Id, null, old.Id));
        var controller = CreateController(db, new RecordingNotificationService(), admin);
        ApprovalOk(await controller.UpdateSettings(new() { RestrictExecutorDeadlineChanges = true }, default));
        var request = BulkJournalRequest(tasks.ToArray());
        request.AuthorUserId = author.Id;
        request.AssigneeUserId = worker.Id;
        request.DueAt = DateTime.UtcNow.Date.AddDays(6).AddHours(9);
        request.ExpectedDueAtById = tasks.ToDictionary(task => task.Id, task => task.DueAt);
        db.ChangeTracker.Clear();

        var result = await controller.BulkUpdateTasks(request, default);

        Assert.Equal(tasks.Count, GetAnonymousInt(Assert.IsType<OkObjectResult>(result.Result).Value, "updated"));
        Assert.All(await db.TaskJournalItems.AsNoTracking().ToListAsync(), task =>
        {
            Assert.Equal(author.Id, task.AuthorUserId);
            Assert.Equal(worker.Id, task.AssigneeUserId);
            Assert.Equal(request.DueAt, task.DueAt);
        });
        Assert.Equal(tasks.Count, await db.TaskJournalComments.CountAsync(item => item.Kind == "system"
            && item.Text.Contains("Постановщик") && item.Text.Contains("Исполнитель") && item.Text.Contains("Срок")));
    }

    [Fact]
    public async Task BulkJournal_ChecksDeadlineAgainstBothAuthorsBeforeApplyingAnyChanges()
    {
        await using var db = await CreateContextAsync();
        var admin = await CreateAdminUserAsync(db, "admin@example.test", "Администратор");
        var next = await CreateAdminUserAsync(db, "next@example.test", "Новый постановщик");
        var first = await CreateTaskAsync(db, admin.Id, null, next.Id);
        var second = await CreateTaskAsync(db, admin.Id, null, admin.Id);
        var controller = CreateController(db, new RecordingNotificationService(), admin);
        ApprovalOk(await controller.UpdateSettings(new() { RestrictExecutorDeadlineChanges = true }, default));
        var request = BulkJournalRequest(first, second);
        request.AuthorUserId = next.Id;
        request.DueAt = DateTime.UtcNow.AddDays(5);
        request.ExpectedDueAtById = new() { [first.Id] = first.DueAt, [second.Id] = second.DueAt };
        var result = await controller.BulkUpdateTasks(request, default);
        Assert.IsType<ConflictObjectResult>(result.Result);
        Assert.False(db.ChangeTracker.HasChanges());
        Assert.All(await db.TaskJournalItems.AsNoTracking().ToListAsync(), task => Assert.Equal(admin.Id, task.AuthorUserId));
    }

    [Fact]
    public async Task BulkJournal_SubmissionUsesNewAuthorAndNotifiesFormerAuthorOnReassignment()
    {
        await using var db = await CreateContextAsync();
        var admin = await CreateAdminUserAsync(db, "admin@example.test", "Администратор");
        var old = await CreateAdminUserAsync(db, "old@example.test", "Автор");
        var next = await CreateAdminUserAsync(db, "next@example.test", "Новый постановщик");
        var worker = await CreateTaskUserAsync(db, "worker@example.test", "Исполнитель", canEdit: true);
        var task = await CreateTaskAsync(db, old.Id, null, admin.Id);
        var notifications = new RecordingNotificationService();
        var controller = CreateController(db, notifications, admin);
        ApprovalOk(await controller.UpdateSettings(new()
        {
            CompletionApprovalMode = "all",
            CompletionApprovalOrder = "authorFirst",
            CompletionApprovalReviewerUserId = old.Id,
        }, default));
        var request = BulkJournalRequest(task);
        request.AuthorUserId = next.Id;
        request.AssigneeUserId = worker.Id;
        request.Status = "onApproval";
        request.Result = "Документ готов";
        var result = await controller.BulkUpdateTasks(request, default);
        Assert.IsType<OkObjectResult>(result.Result);
        var approver = await db.TaskJournalParticipants.AsNoTracking().SingleAsync(item => item.Role == "approver");
        Assert.Equal(next.Id, approver.UserId);
        Assert.Equal("pending", approver.ApprovalStatus);
        Assert.Contains(old.Id, Assert.Single(notifications.ReassignedTasks).AdditionalRecipientUserIds);
    }

    [Fact]
    public async Task BulkJournal_ChatFailureRollsBackTaskAndHistoryBeforeNotifications()
    {
        var fault = new FailBulkJournalChatSave();
        await using var db = await CreateContextAsync(fault);
        var admin = await CreateAdminUserAsync(db, "admin@example.test", "Администратор");
        var next = await CreateAdminUserAsync(db, "next@example.test", "Новый постановщик");
        var task = await CreateTaskAsync(db, admin.Id, null, admin.Id);
        db.InternalChatThreads.Add(new InternalChatThread
        {
            Kind = InternalChatThreadKinds.Task,
            Name = task.Title,
            TaskJournalItemId = task.Id,
            CreatedByUserId = admin.Id,
            Members = [new InternalChatMember { UserId = admin.Id, Role = "owner" }],
        });
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var request = BulkJournalRequest(task);
        request.AuthorUserId = next.Id;
        var notifications = new RecordingNotificationService();
        var controller = CreateController(db, notifications, admin);
        fault.Enabled = true;
        await Assert.ThrowsAsync<IOException>(() => controller.BulkUpdateTasks(request, default));
        db.ChangeTracker.Clear();
        Assert.Null(db.Database.CurrentTransaction);
        Assert.Equal(admin.Id, (await db.TaskJournalItems.AsNoTracking().SingleAsync()).AuthorUserId);
        Assert.Equal("owner", (await db.InternalChatMembers.AsNoTracking().SingleAsync()).Role);
        Assert.Empty(await db.TaskJournalComments.ToListAsync());
        Assert.Empty(notifications.ChangedTasks);
    }

    private sealed class FailBulkJournalChatSave : SaveChangesInterceptor
    {
        public bool Enabled { get; set; }

        public override ValueTask<InterceptionResult<int>> SavingChangesAsync(
            DbContextEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            if (Enabled && eventData.Context!.ChangeTracker.Entries<InternalChatMember>().Any(item => item.State == EntityState.Added))
                throw new IOException("Simulated chat membership write failure.");
            return ValueTask.FromResult(result);
        }
    }
}
