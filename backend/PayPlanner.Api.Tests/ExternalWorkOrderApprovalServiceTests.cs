using System.Security.Cryptography;
using System.Text.RegularExpressions;
using Microsoft.Data.Sqlite;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Notifications;
using PayPlanner.Api.Services.Storage;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class ExternalWorkOrderApprovalServiceTests(PostgreSqlModelTemplate postgresTemplate)
    : IClassFixture<PostgreSqlModelTemplate>
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task EmailAndMaxDeliveryUsesSecureFormAndAuthorizedPortalAccount(bool postgres)
    {
        await using var fixture = await Fixture.CreateAsync(enabled: true, withMax: true,
            postgresTemplate: postgres ? postgresTemplate : null);
        var clientId = await fixture.Db.ClientCases.Where(item => item.Id == fixture.CaseId)
            .Select(item => item.ClientId!.Value).SingleAsync();
        var account = new ClientPortalAccount
        {
            ClientId = clientId,
            Email = "client@example.test",
            DisplayName = "Иван Иванов",
            IsActive = true
        };
        fixture.Db.ClientPortalCaseGrants.Add(new ClientPortalCaseGrant
        {
            Account = account,
            ClientCaseId = fixture.CaseId,
            CanViewApprovals = true
        });
        await fixture.Db.SaveChangesAsync();

        var request = new CreateExternalWorkOrderApprovalRequest
        {
            RecipientName = " Иван Иванов ",
            RecipientEmail = " Client@Example.Test ",
            RecipientType = " Client ",
            DeliveryChannel = "email_and_max"
        };
        var preview = await fixture.Service.PreviewAsync(fixture.CaseId, request, CancellationToken.None);
        Assert.Equal("Иван Иванов", preview.RecipientName);
        Assert.Equal("client@example.test", preview.RecipientEmail);
        Assert.Equal("client", preview.RecipientType);
        Assert.Equal(1, preview.Snapshot.Version);
        Assert.Equal("Публичное описание", Assert.Single(preview.Snapshot.Items).Description);
        Assert.False(string.IsNullOrWhiteSpace(preview.PreviewKey));
        await AssertNoApprovalSideEffectsAsync(fixture);

        request.ExpectedPreviewKey = preview.PreviewKey;
        var status = await fixture.Service.CreateAsync(fixture.CaseId, request, 7, "Менеджер", CancellationToken.None);
        Assert.Equal(preview.Snapshot.Version, status.Version);
        Assert.Equal(preview.RecipientEmail, status.RecipientEmail);
        Assert.Single(fixture.Email.Messages);
        var maxRequest = Assert.Single(fixture.MaxOutbox.Requests);
        Assert.Equal(account.Id, maxRequest.RecipientPortalAccountId);
        Assert.Equal(MaxMessengerScenarios.Confirmations, maxRequest.Scenario);
        Assert.Contains(":v1", maxRequest.EventKey, StringComparison.Ordinal);
        Assert.StartsWith("https://", maxRequest.ActionUrl, StringComparison.Ordinal);
        Assert.DoesNotContain(fixture.Email.Otp, maxRequest.Text, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData(false, "provider_unavailable")]
    [InlineData(false, "missing_account")]
    [InlineData(false, "wrong_case")]
    [InlineData(false, "revoked_grant")]
    [InlineData(false, "revoked_account")]
    [InlineData(false, "inactive_account")]
    [InlineData(false, "missing_approval_permission")]
    [InlineData(false, "ambiguous_account")]
    [InlineData(true, "wrong_case")]
    [InlineData(true, "revoked_grant")]
    public async Task EmailAndMaxPreviewRejectsTheSameIneligibleRecipientsAsSending(bool postgres, string scenario)
    {
        var withMax = scenario != "provider_unavailable";
        await using var fixture = await Fixture.CreateAsync(enabled: true, withMax: withMax,
            postgresTemplate: postgres ? postgresTemplate : null);
        if (scenario != "missing_account")
        {
            var clientCase = await fixture.Db.ClientCases.SingleAsync(item => item.Id == fixture.CaseId);
            var grantedCase = scenario == "wrong_case"
                ? new ClientCase { ClientId = clientCase.ClientId, Title = "Другое дело", CaseNumber = "A-2" }
                : clientCase;
            fixture.Db.ClientPortalCaseGrants.Add(new ClientPortalCaseGrant
            {
                Account = new ClientPortalAccount
                {
                    ClientId = clientCase.ClientId,
                    Email = "client@example.test",
                    IsActive = scenario != "inactive_account",
                    RevokedAt = scenario == "revoked_account" ? DateTime.UtcNow : null
                },
                ClientCase = grantedCase,
                CanViewApprovals = scenario != "missing_approval_permission",
                RevokedAt = scenario == "revoked_grant" ? DateTime.UtcNow : null
            });
            if (scenario == "ambiguous_account")
            {
                fixture.Db.ClientPortalCaseGrants.Add(new ClientPortalCaseGrant
                {
                    Account = new ClientPortalAccount { ClientId = clientCase.ClientId, Email = "client@example.test" },
                    ClientCase = clientCase,
                    CanViewApprovals = true
                });
            }
            await fixture.Db.SaveChangesAsync();
        }

        var request = new CreateExternalWorkOrderApprovalRequest
        {
            RecipientName = "Клиент",
            RecipientEmail = "client@example.test",
            DeliveryChannel = "email_and_max"
        };
        var previewError = await Assert.ThrowsAsync<ExternalWorkOrderApprovalException>(() =>
            fixture.Service.PreviewAsync(fixture.CaseId, request, CancellationToken.None));
        Assert.Equal(withMax ? "max_recipient_unavailable" : "delivery_unavailable", previewError.Code);
        await AssertNoApprovalSideEffectsAsync(fixture);

        var createError = await Assert.ThrowsAsync<ExternalWorkOrderApprovalException>(() =>
            fixture.Service.CreateAsync(fixture.CaseId, request, 7, "Менеджер", CancellationToken.None));
        Assert.Equal(previewError.Code, createError.Code);
        Assert.Equal(previewError.Message, createError.Message);

        request.DeliveryChannel = "email";
        var emailPreview = await fixture.Service.PreviewAsync(fixture.CaseId, request, CancellationToken.None);
        Assert.Equal("client@example.test", emailPreview.RecipientEmail);
        Assert.Equal(1, emailPreview.Snapshot.Version);
        await AssertNoApprovalSideEffectsAsync(fixture);
    }

    private static async Task AssertNoApprovalSideEffectsAsync(Fixture fixture)
    {
        Assert.Empty(fixture.Email.Messages);
        Assert.Empty(fixture.MaxOutbox.Requests);
        Assert.False(fixture.Db.ChangeTracker.HasChanges());
        Assert.False(await fixture.Db.MaxOutboxMessages.AnyAsync());
        Assert.False(await fixture.Db.ExternalWorkOrderApprovalRequests.AnyAsync());
        var workOrder = await fixture.Db.ClientCaseWorkOrders.AsNoTracking().SingleAsync();
        Assert.Equal("draft", workOrder.Status);
        Assert.Null(workOrder.ApprovalRequestedAt);
        Assert.Null(workOrder.ApprovalRequestedByUserId);
        Assert.Empty(workOrder.ApprovalRequestedByUserName);
        var clientCase = await fixture.Db.ClientCases.AsNoTracking().SingleAsync(item => item.Id == fixture.CaseId);
        Assert.Empty(clientCase.EventHistory);
    }

    [Fact]
    public async Task Create_open_and_approve_uses_immutable_public_snapshot()
    {
        await using var fixture = await Fixture.CreateAsync(enabled: true);
        var status = await fixture.Service.CreateAsync(
            fixture.CaseId,
            new CreateExternalWorkOrderApprovalRequest
            {
                RecipientName = "Иван Иванов",
                RecipientEmail = "client@example.test",
                RecipientType = "client",
            },
            7,
            "Менеджер",
            CancellationToken.None);

        var entity = await fixture.Db.ExternalWorkOrderApprovalRequests.SingleAsync();
        Assert.DoesNotContain("Внутренняя заметка", entity.SnapshotJson, StringComparison.Ordinal);
        Assert.DoesNotContain("Секретный исполнитель", entity.SnapshotJson, StringComparison.Ordinal);
        Assert.DoesNotContain(fixture.Email.Token, entity.AccessTokenHash, StringComparison.Ordinal);
        Assert.DoesNotContain(fixture.Email.Otp, entity.OtpHash, StringComparison.Ordinal);

        var opened = await fixture.Service.OpenAsync(status.PublicId, fixture.Email.Token, CancellationToken.None);
        Assert.Equal("opened", opened.Status);
        Assert.Equal(DateTimeKind.Utc, opened.ExpiresAt.Kind);
        Assert.Equal("Подготовка заявления", opened.Snapshot.Items.Single().ServiceName);
        Assert.Equal(15_000m, opened.Snapshot.TotalAmount);
        Assert.Empty(opened.Snapshot.Attachments);

        var result = await fixture.Service.DecideAsync(
            status.PublicId,
            new PublicWorkOrderApprovalDecisionRequest
            {
                Token = fixture.Email.Token,
                Otp = fixture.Email.Otp,
                Decision = "approved",
                Comment = "Согласовано.",
            },
            "127.0.0.1",
            "test-browser",
            CancellationToken.None);

        Assert.Equal("approved", result.Status);
        Assert.Equal(opened.PublicId, result.PublicId);
        Assert.Equal(opened.Snapshot.Version, result.Version);
        var workOrder = await fixture.Db.ClientCaseWorkOrders.SingleAsync();
        Assert.Equal("approved", workOrder.Status);
        Assert.Equal("Иван Иванов", workOrder.ApprovalDecisionByUserName);
        Assert.Equal(1, fixture.Notifier.DecisionCount);

        fixture.Db.ChangeTracker.Clear();
        var repeated = await fixture.Service.DecideAsync(
            status.PublicId,
            new PublicWorkOrderApprovalDecisionRequest
            {
                Token = fixture.Email.Token,
                Otp = fixture.Email.Otp,
                Decision = "approved",
            },
            "127.0.0.1",
            "test-browser",
            CancellationToken.None);
        Assert.Equal(DateTimeKind.Utc, repeated.DecisionAt?.Kind);
        Assert.Equal(result.PublicId, repeated.PublicId);
        Assert.Equal(result.Version, repeated.Version);
        var reopened = await fixture.Service.OpenAsync(status.PublicId, fixture.Email.Token, CancellationToken.None);
        Assert.Equal(result.DecisionAt, reopened.DecisionAt);
        Assert.Equal(DateTimeKind.Utc, reopened.DecisionAt?.Kind);
        Assert.Equal(DateTimeKind.Utc, reopened.ExpiresAt.Kind);
        var latest = await fixture.Service.GetLatestStatusAsync(fixture.CaseId, CancellationToken.None);
        Assert.NotNull(latest);
        var history = Assert.Single((await fixture.Service.GetHistoryAsync(fixture.CaseId, null, CancellationToken.None)).Items);
        foreach (var saved in new[] { latest, history })
        {
            Assert.Equal(DateTimeKind.Utc, saved.CreatedAt.Kind);
            Assert.Equal(DateTimeKind.Utc, saved.ExpiresAt.Kind);
            Assert.Equal(DateTimeKind.Utc, saved.OpenedAt?.Kind);
            Assert.Equal(DateTimeKind.Utc, saved.LastSentAt?.Kind);
            Assert.Equal(DateTimeKind.Utc, saved.DecisionAt?.Kind);
        }
        Assert.Equal(result.DecisionAt, repeated.DecisionAt);
        Assert.Equal(1, fixture.Notifier.DecisionCount);
    }

    [Theory]
    [InlineData(false, "approved")]
    [InlineData(true, "approved")]
    [InlineData(false, "rejected")]
    [InlineData(true, "rejected")]
    [InlineData(false, "revision_requested")]
    [InlineData(true, "revision_requested")]
    public async Task Expired_public_link_does_not_change_a_completed_decision(bool postgres, string decision)
    {
        await using var fixture = await Fixture.CreateAsync(enabled: true,
            postgresTemplate: postgres ? postgresTemplate : null);
        var status = await fixture.SendAsync();
        var request = new PublicWorkOrderApprovalDecisionRequest
        {
            Token = fixture.Email.Token,
            Otp = fixture.Email.Otp,
            Decision = decision,
            Comment = "Исходный ответ.",
        };
        var completed = await fixture.Service.DecideAsync(status.PublicId, request, null, null, CancellationToken.None);
        Assert.Equal(decision, completed.Status);
        var open = await fixture.Service.OpenAsync(status.PublicId, fixture.Email.Token, CancellationToken.None);
        Assert.Equal(decision, open.Status);
        var baseline = await fixture.Db.ExternalWorkOrderApprovalRequests.AsNoTracking().SingleAsync();
        Assert.Equal(TimeSpan.FromHours(72), baseline.ExpiresAt - baseline.CreatedAt);
        var expiredAt = DateTime.UtcNow.AddMinutes(-1);
        await fixture.Db.ExternalWorkOrderApprovalRequests
            .ExecuteUpdateAsync(set => set.SetProperty(item => item.ExpiresAt, expiredAt));

        var openError = await Assert.ThrowsAsync<ExternalWorkOrderApprovalException>(() =>
            fixture.Service.OpenAsync(status.PublicId, fixture.Email.Token, CancellationToken.None));
        Assert.Equal("link_expired", openError.Code);
        var replyError = await Assert.ThrowsAsync<ExternalWorkOrderApprovalException>(() =>
            fixture.Service.DecideAsync(status.PublicId, request, null, null, CancellationToken.None));
        Assert.Equal("link_expired", replyError.Code);
        var stored = await fixture.Db.ExternalWorkOrderApprovalRequests.AsNoTracking().SingleAsync();
        Assert.Equal(decision, stored.Status);
        Assert.Equal(baseline.Decision, stored.Decision);
        Assert.Equal(baseline.DecisionAt, stored.DecisionAt);
        Assert.Equal(baseline.DecisionComment, stored.DecisionComment);
        var workOrder = await fixture.Db.ClientCaseWorkOrders.AsNoTracking().SingleAsync();
        Assert.Equal(decision == "approved" ? "approved" : "revision_required", workOrder.Status);
        Assert.Equal(stored.DecisionAt, workOrder.ApprovalDecisionAt);
        Assert.Equal(1, fixture.Notifier.DecisionCount);
        Assert.Equal(0, fixture.Notifier.ExpiredCount);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Final_decision_requires_the_correct_otp_to_replay_without_writes(bool postgres)
    {
        await using var fixture = await Fixture.CreateAsync(enabled: true,
            postgresTemplate: postgres ? postgresTemplate : null);
        var status = await fixture.SendAsync();
        var invalidOtp = fixture.Email.Otp == "000000" ? "999999" : "000000";
        var request = new PublicWorkOrderApprovalDecisionRequest
        {
            Token = fixture.Email.Token,
            Otp = invalidOtp,
            Decision = "approved",
            Comment = "Исходный ответ.",
        };
        var pendingError = await Assert.ThrowsAsync<ExternalWorkOrderApprovalException>(() =>
            fixture.Service.DecideAsync(status.PublicId, request, null, null, CancellationToken.None));
        Assert.Equal("invalid_confirmation", pendingError.Code);
        request.Otp = fixture.Email.Otp;
        await fixture.Service.DecideAsync(status.PublicId, request, "127.0.0.1", "initial-browser", CancellationToken.None);
        var baseline = await fixture.Db.ExternalWorkOrderApprovalRequests.AsNoTracking().SingleAsync();
        var originalOrder = await fixture.Db.ClientCaseWorkOrders.AsNoTracking().SingleAsync();
        var originalHistory = await fixture.Db.ClientCases.Select(item => item.EventHistory).SingleAsync();
        Assert.Equal(1, baseline.FailedAttempts);

        request.Comment = "Другой ответ при повторе.";
        var replay = await fixture.Service.DecideAsync(status.PublicId, request, "127.0.0.2", "repeat-browser", CancellationToken.None);
        Assert.Equal(baseline.DecisionAt, replay.DecisionAt);
        Assert.Equal(baseline.DecisionComment, replay.Comment);
        Assert.Equal("approved", replay.Decision);
        foreach (var otp in new[] { null, invalidOtp })
        {
            request.Otp = otp;
            var rejectedReplay = await Assert.ThrowsAsync<ExternalWorkOrderApprovalException>(() =>
                fixture.Service.DecideAsync(status.PublicId, request, null, null, CancellationToken.None));
            Assert.Equal("invalid_confirmation", rejectedReplay.Code);
        }
        request.Decision = "rejected";
        var invalidChange = await Assert.ThrowsAsync<ExternalWorkOrderApprovalException>(() =>
            fixture.Service.DecideAsync(status.PublicId, request, null, null, CancellationToken.None));
        Assert.Equal("invalid_confirmation", invalidChange.Code);
        request.Otp = fixture.Email.Otp;
        var conflictingChange = await Assert.ThrowsAsync<ExternalWorkOrderApprovalException>(() =>
            fixture.Service.DecideAsync(status.PublicId, request, null, null, CancellationToken.None));
        Assert.Equal("already_decided", conflictingChange.Code);

        var stored = await fixture.Db.ExternalWorkOrderApprovalRequests.AsNoTracking().SingleAsync();
        Assert.Equal(baseline.Status, stored.Status);
        Assert.Equal(baseline.Decision, stored.Decision);
        Assert.Equal(baseline.DecisionAt, stored.DecisionAt);
        Assert.Equal(baseline.DecisionComment, stored.DecisionComment);
        Assert.Equal(baseline.DecisionIpHash, stored.DecisionIpHash);
        Assert.Equal(baseline.DecisionUserAgent, stored.DecisionUserAgent);
        Assert.Equal(baseline.FailedAttempts, stored.FailedAttempts);
        var workOrder = await fixture.Db.ClientCaseWorkOrders.AsNoTracking().SingleAsync();
        Assert.Equal(originalOrder.Status, workOrder.Status);
        Assert.Equal(originalOrder.ApprovalDecisionAt, workOrder.ApprovalDecisionAt);
        Assert.Equal(originalOrder.ApprovalComment, workOrder.ApprovalComment);
        Assert.Equal(originalHistory, await fixture.Db.ClientCases.Select(item => item.EventHistory).SingleAsync());
        Assert.Equal(1, fixture.Notifier.DecisionCount);
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(true, false)]
    [InlineData(false, true)]
    [InlineData(true, true)]
    public async Task Decision_is_preserved_when_a_stale_context_attempts_to_decide_or_revoke(bool postgres, bool revoke)
    {
        var pause = new PauseDecisionSave();
        await using var fixture = await Fixture.CreateAsync(enabled: true, interceptor: pause,
            postgresTemplate: postgres ? postgresTemplate : null);
        var status = await fixture.SendAsync();
        var request = new PublicWorkOrderApprovalDecisionRequest
        {
            Token = fixture.Email.Token,
            Otp = fixture.Email.Otp,
            Decision = "approved",
        };
        await using var otherDb = fixture.OpenAnotherContext();
        _ = await otherDb.ExternalWorkOrderApprovalRequests.SingleAsync();
        var otherService = fixture.ServiceFor(otherDb);

        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        var first = fixture.Service.DecideAsync(status.PublicId, request, null, null, deadline.Token);
        if (await Task.WhenAny(first, pause.Reached.Task).WaitAsync(deadline.Token) == first)
        {
            await first;
            Assert.Fail("Decision completed without reaching the controlled save point.");
        }
        var started = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var second = Task.Run(async () =>
        {
            started.SetResult();
            if (revoke)
            {
                Assert.False(await otherService.RevokeAsync(fixture.CaseId, 7, "Менеджер", deadline.Token, status.PublicId));
                return;
            }

            var conflict = await Assert.ThrowsAsync<ExternalWorkOrderApprovalException>(() => otherService.DecideAsync(
                status.PublicId, new PublicWorkOrderApprovalDecisionRequest
                {
                    Token = request.Token,
                    Otp = request.Otp,
                    Decision = "rejected",
                }, null, null, deadline.Token));
            Assert.Equal("already_decided", conflict.Code);
        }, deadline.Token);
        try
        {
            await started.Task.WaitAsync(deadline.Token);
        }
        finally
        {
            pause.Release.TrySetResult();
        }

        Assert.Equal("approved", (await first).Status);
        await second;
        Assert.Equal("approved", await otherDb.ExternalWorkOrderApprovalRequests.AsNoTracking().Select(x => x.Status).SingleAsync());
        Assert.Equal("approved", await otherDb.ClientCaseWorkOrders.AsNoTracking().Select(x => x.Status).SingleAsync());
        Assert.Equal(1, fixture.Notifier.DecisionCount);
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(false, true)]
    [InlineData(true, false)]
    [InlineData(true, true)]
    public async Task Older_external_request_cannot_overwrite_internal_approval(bool postgres, bool resubmitted)
    {
        await using var fixture = await Fixture.CreateAsync(enabled: true, postgresTemplate: postgres ? postgresTemplate : null);
        var sent = await fixture.SendAsync();
        await using var otherDb = fixture.OpenAnotherContext();
        var order = await otherDb.ClientCaseWorkOrders.SingleAsync();
        if (resubmitted)
            order.ApprovalRequestedAt = order.ApprovalRequestedAt!.Value.AddMinutes(1);
        else
            order.Status = "approved";
        order.ApprovalComment = "Внутреннее решение";
        await otherDb.SaveChangesAsync();

        var failure = await Assert.ThrowsAsync<ExternalWorkOrderApprovalException>(() => fixture.Service.DecideAsync(
            sent.PublicId, new PublicWorkOrderApprovalDecisionRequest
            {
                Token = fixture.Email.Token,
                Otp = fixture.Email.Otp,
                Decision = "rejected",
            }, null, null, CancellationToken.None));
        Assert.Equal("link_unavailable", failure.Code);
        var persisted = await otherDb.ClientCaseWorkOrders.AsNoTracking().SingleAsync();
        Assert.Equal(resubmitted ? "pending_approval" : "approved", persisted.Status);
        Assert.Equal("Внутреннее решение", persisted.ApprovalComment);
        Assert.Equal(0, fixture.Notifier.DecisionCount);
    }

    [Fact]
    public async Task Rejection_remains_distinct_from_a_revision_and_does_not_approve_the_work_order()
    {
        await using var fixture = await Fixture.CreateAsync(enabled: true);
        var status = await fixture.SendAsync();
        var request = new PublicWorkOrderApprovalDecisionRequest
        {
            Token = fixture.Email.Token,
            Otp = fixture.Email.Otp,
            Decision = "rejected",
            Comment = "Не подходит.",
        };

        var result = await fixture.Service.DecideAsync(status.PublicId, request, null, null, CancellationToken.None);
        Assert.Equal("rejected", result.Status);
        Assert.Equal("rejected", result.Decision);
        Assert.Equal("revision_required", await fixture.Db.ClientCaseWorkOrders.Select(x => x.Status).SingleAsync());
        Assert.Contains("Клиент отклонил", await fixture.Db.ClientCases.Select(x => x.EventHistory).SingleAsync());
        var opened = await fixture.Service.OpenAsync(status.PublicId, fixture.Email.Token, CancellationToken.None);
        Assert.Equal("rejected", opened.Status);
        var repeated = await fixture.Service.DecideAsync(status.PublicId, request, null, null, CancellationToken.None);
        Assert.Equal(result.DecisionAt, repeated.DecisionAt);
        Assert.Equal(1, fixture.Notifier.DecisionCount);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Stale_request_cannot_lose_invalid_otp_attempts(bool postgres)
    {
        await using var fixture = await Fixture.CreateAsync(enabled: true, postgresTemplate: postgres ? postgresTemplate : null);
        var status = await fixture.SendAsync();
        var request = new PublicWorkOrderApprovalDecisionRequest
        {
            Token = fixture.Email.Token,
            Otp = fixture.Email.Otp == "000000" ? "111111" : "000000",
            Decision = "approved",
        };
        await using var otherDb = fixture.OpenAnotherContext();
        _ = await otherDb.ExternalWorkOrderApprovalRequests.SingleAsync();
        var otherService = fixture.ServiceFor(otherDb);

        for (var index = 0; index < 4; index++)
        {
            var failure = await Assert.ThrowsAsync<ExternalWorkOrderApprovalException>(() =>
                fixture.Service.DecideAsync(status.PublicId, request, null, null, CancellationToken.None));
            Assert.Equal("invalid_confirmation", failure.Code);
        }
        var last = await Assert.ThrowsAsync<ExternalWorkOrderApprovalException>(() =>
            otherService.DecideAsync(status.PublicId, request, null, null, CancellationToken.None));

        Assert.Equal("invalid_confirmation", last.Code);
        var persisted = await otherDb.ExternalWorkOrderApprovalRequests.AsNoTracking().SingleAsync();
        Assert.Equal(5, persisted.FailedAttempts);
        Assert.Equal("locked", persisted.Status);
        Assert.Equal(0, fixture.Notifier.DecisionCount);
    }

    private static async Task<ExternalWorkOrderApprovalRequest> RecordPriorDecisionAsync(Fixture fixture, string decision)
    {
        await fixture.SendAsync();
        var request = await fixture.Db.ExternalWorkOrderApprovalRequests.Include(item => item.WorkOrder).SingleAsync();
        request.Status = request.Decision = decision;
        request.DecisionComment = "Первое решение клиента";
        request.DecisionAt = DateTime.UtcNow;
        request.WorkOrder.Status = decision == "approved" ? "approved" : "revision_required";
        request.WorkOrder.ApprovalDecisionAt = request.DecisionAt;
        request.WorkOrder.ApprovalDecisionByUserName = request.RecipientName;
        request.WorkOrder.ApprovalComment = request.DecisionComment;
        await fixture.Db.SaveChangesAsync();
        return request;
    }

    private static void AssertFreshApproval(ClientCaseWorkOrder order)
    {
        Assert.Equal("pending_approval", order.Status);
        Assert.Null(order.ApprovalDecisionAt);
        Assert.Null(order.ApprovalDecisionByUserId);
        Assert.Empty(order.ApprovalDecisionByUserName);
        Assert.Empty(order.ApprovalComment);
    }

    [Theory]
    [InlineData("approved")]
    [InlineData("rejected")]
    [InlineData("revision_requested")]
    public async Task Apr01_NewVersionClearsOnlyCurrentDecisionAndKeepsPreviousSnapshot(string decision)
    {
        await using var fixture = await Fixture.CreateAsync(enabled: true);
        var previous = await RecordPriorDecisionAsync(fixture, decision);
        if (decision != "approved")
        {
            previous.WorkOrder.Title = "Исправленный заказ-наряд";
            await fixture.Db.SaveChangesAsync();
        }

        var sent = await fixture.SendAsync();
        var current = await fixture.Db.ClientCaseWorkOrders.AsNoTracking().SingleAsync();
        AssertFreshApproval(current);
        Assert.Equal(sent.CreatedAt, current.ApprovalRequestedAt);
        var requests = await fixture.Db.ExternalWorkOrderApprovalRequests.AsNoTracking().OrderBy(item => item.Version).ToListAsync();
        Assert.Equal(new[] { decision, "pending" }, requests.Select(item => item.Status));
        Assert.Equal(previous.SnapshotJson, requests[0].SnapshotJson);
        Assert.Equal(previous.DecisionAt, requests[0].DecisionAt);
        Assert.Equal(previous.DecisionComment, requests[0].DecisionComment);
        var history = await fixture.Service.GetHistoryAsync(fixture.CaseId, null, CancellationToken.None);
        Assert.Equal(new[] { 2, 1 }, history.Items.Select(item => item.Version));
        Assert.Equal(decision, history.Items[1].Decision);
        Assert.Equal(previous.DecisionComment, history.Items[1].DecisionComment);
        Assert.Null(history.Items[0].DecisionAt);
        Assert.Equal(0, fixture.Notifier.DecisionCount);
        Assert.False(await fixture.Db.Payments.AnyAsync());
    }

    [Theory]
    [InlineData("approved")]
    [InlineData("rejected")]
    [InlineData("revision_requested")]
    public async Task Apr01_DeliveryFailureRestoresPreviousDecisionWithoutChangingHistory(string decision)
    {
        await using var fixture = await Fixture.CreateAsync(enabled: true);
        var previous = await RecordPriorDecisionAsync(fixture, decision);
        ClientCaseWorkOrder? inFlight = null;
        fixture.Email.SendCallback = async () =>
        {
            await using var observer = fixture.OpenAnotherContext();
            inFlight = await observer.ClientCaseWorkOrders.AsNoTracking().SingleAsync();
            throw new InvalidOperationException("Synthetic transport failure.");
        };
        var failure = await Assert.ThrowsAsync<ExternalWorkOrderApprovalException>(() => fixture.SendAsync());
        Assert.Equal("delivery_failed", failure.Code);
        AssertFreshApproval(Assert.IsType<ClientCaseWorkOrder>(inFlight));
        var order = await fixture.Db.ClientCaseWorkOrders.AsNoTracking().SingleAsync();
        Assert.Equal(previous.WorkOrder.Status, order.Status);
        Assert.Equal(previous.CreatedAt, order.ApprovalRequestedAt);
        Assert.Equal(previous.CreatedByUserId, order.ApprovalRequestedByUserId);
        Assert.Equal(previous.CreatedByUserName, order.ApprovalRequestedByUserName);
        Assert.Equal(previous.DecisionAt, order.ApprovalDecisionAt);
        Assert.Null(order.ApprovalDecisionByUserId);
        Assert.Equal(previous.RecipientName, order.ApprovalDecisionByUserName);
        Assert.Equal(previous.DecisionComment, order.ApprovalComment);
        var requests = await fixture.Db.ExternalWorkOrderApprovalRequests.AsNoTracking().OrderBy(item => item.Version).ToListAsync();
        Assert.Equal(new[] { decision, "delivery_failed" }, requests.Select(item => item.Status));
        Assert.Equal(previous.SnapshotJson, requests[0].SnapshotJson);
        Assert.Null(requests[1].DecisionAt);
        Assert.Equal(0, fixture.Notifier.DecisionCount);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Apr01_InternalDecisionIsRestoredOnlyIfTheFailedRequestStillOwnsTheOrder(bool replaced)
    {
        await using var fixture = await Fixture.CreateAsync(enabled: true);
        var before = await fixture.Db.ClientCaseWorkOrders.SingleAsync();
        before.Status = "approved";
        before.ApprovalRequestedAt = DateTime.UtcNow.AddDays(-2);
        before.ApprovalDecisionAt = DateTime.UtcNow.AddDays(-1);
        before.ApprovalDecisionByUserId = 33;
        before.ApprovalDecisionByUserName = "Согласующий";
        before.ApprovalComment = "Внутреннее решение";
        await fixture.Db.SaveChangesAsync();
        ClientCaseWorkOrder? inFlight = null;
        fixture.Email.SendCallback = async () =>
        {
            await using var observer = fixture.OpenAnotherContext();
            inFlight = await observer.ClientCaseWorkOrders.AsNoTracking().SingleAsync();
            if (replaced)
            {
                // Another internal submission has its own initiator and instruction.
                var pending = await observer.ClientCaseWorkOrders.SingleAsync();
                pending.ApprovalRequestedByUserId = 44;
                pending.ApprovalRequestedByUserName = "Другой сотрудник";
                pending.ApprovalComment = "Проверить новую смету";
                await observer.SaveChangesAsync();
            }
            throw new InvalidOperationException("Synthetic transport failure.");
        };
        var failure = await Assert.ThrowsAsync<ExternalWorkOrderApprovalException>(() => fixture.SendAsync());
        Assert.Equal("delivery_failed", failure.Code);
        AssertFreshApproval(Assert.IsType<ClientCaseWorkOrder>(inFlight));
        var current = await fixture.Db.ClientCaseWorkOrders.AsNoTracking().SingleAsync();
        if (replaced)
        {
            Assert.Equal("pending_approval", current.Status);
            Assert.Equal(44, current.ApprovalRequestedByUserId);
            Assert.Equal("Проверить новую смету", current.ApprovalComment);
            Assert.Null(current.ApprovalDecisionAt);
            Assert.Null(current.ApprovalDecisionByUserId);
            Assert.Empty(current.ApprovalDecisionByUserName);
        }
        else
        {
            Assert.Equal("approved", current.Status);
            Assert.Equal(before.ApprovalRequestedAt, current.ApprovalRequestedAt);
            Assert.Equal(before.ApprovalDecisionAt, current.ApprovalDecisionAt);
            Assert.Equal(before.ApprovalDecisionByUserId, current.ApprovalDecisionByUserId);
            Assert.Equal(before.ApprovalDecisionByUserName, current.ApprovalDecisionByUserName);
            Assert.Equal(before.ApprovalComment, current.ApprovalComment);
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Late_delivery_failure_cannot_revert_a_superseding_request(bool postgres)
    {
        await using var fixture = await Fixture.CreateAsync(enabled: true, postgresTemplate: postgres ? postgresTemplate : null);
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        var sending = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        fixture.Email.SendCallback = async () =>
        {
            sending.TrySetResult();
            await release.Task.WaitAsync(deadline.Token);
            throw new InvalidOperationException("Synthetic transport failure.");
        };
        var oldAttempt = fixture.SendAsync();
        await sending.Task.WaitAsync(deadline.Token);

        await using var otherDb = fixture.OpenAnotherContext();
        try
        {
            var newer = await fixture.ServiceFor(otherDb, new RecordingEmailService()).CreateAsync(
                fixture.CaseId, new CreateExternalWorkOrderApprovalRequest
                {
                    RecipientName = "Другой получатель",
                    RecipientEmail = "other@example.test",
                }, null, "Менеджер", deadline.Token);
            Assert.Equal(2, newer.Version);
        }
        finally
        {
            release.TrySetResult();
        }

        var failure = await Assert.ThrowsAsync<ExternalWorkOrderApprovalException>(() => oldAttempt);
        Assert.Equal("delivery_failed", failure.Code);
        var requests = await otherDb.ExternalWorkOrderApprovalRequests.AsNoTracking().OrderBy(item => item.Version).ToListAsync();
        Assert.Equal(new[] { "revoked", "pending" }, requests.Select(item => item.Status).ToArray());
        var workOrder = await otherDb.ClientCaseWorkOrders.AsNoTracking().SingleAsync();
        Assert.Equal("pending_approval", workOrder.Status);
        Assert.Equal(requests[1].CreatedAt, workOrder.ApprovalRequestedAt);
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(false, true)]
    [InlineData(true, false)]
    [InlineData(true, true)]
    public async Task Failed_replacement_returns_work_order_to_draft_without_reactivating_prior_link(bool postgres, bool cancel)
    {
        await using var fixture = await Fixture.CreateAsync(enabled: true, postgresTemplate: postgres ? postgresTemplate : null);
        await fixture.SendAsync();
        using var cancellation = new CancellationTokenSource();
        fixture.Email.SendCallback = () =>
        {
            if (!cancel) throw new InvalidOperationException("Synthetic transport failure.");
            cancellation.Cancel();
            return Task.FromCanceled(cancellation.Token);
        };

        if (cancel)
        {
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => fixture.SendAsync(cancellation.Token));
        }
        else
        {
            var error = await Assert.ThrowsAsync<ExternalWorkOrderApprovalException>(() => fixture.SendAsync());
            Assert.Equal("delivery_failed", error.Code);
        }

        var requests = await fixture.Db.ExternalWorkOrderApprovalRequests.AsNoTracking()
            .OrderBy(item => item.Version).Select(item => item.Status).ToListAsync();
        Assert.Equal(new[] { "revoked", "delivery_failed" }, requests);
        var workOrder = await fixture.Db.ClientCaseWorkOrders.AsNoTracking().SingleAsync();
        Assert.Equal("draft", workOrder.Status);
        Assert.Null(workOrder.ApprovalRequestedAt);
        Assert.Null(workOrder.ApprovalRequestedByUserId);
        Assert.Empty(workOrder.ApprovalRequestedByUserName);
        fixture.Email.SendCallback = null;
        Assert.Equal(3, (await fixture.SendAsync()).Version);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Preview_does_not_send_and_must_match_the_version_that_is_sent(bool postgres)
    {
        await using var fixture = await Fixture.CreateAsync(enabled: true, postgresTemplate: postgres ? postgresTemplate : null);
        var request = new CreateExternalWorkOrderApprovalRequest
        {
            RecipientName = "Клиент",
            RecipientEmail = "client@example.test",
        };
        var first = await fixture.SendAsync();
        var preview = await fixture.Service.PreviewAsync(fixture.CaseId, request, CancellationToken.None);
        Assert.Equal(2, preview.Snapshot.Version);
        Assert.Equal("client@example.test", preview.RecipientEmail);
        Assert.Equal("Публичное описание", Assert.Single(preview.Snapshot.Items).Description);
        Assert.Single(fixture.Email.Messages);
        Assert.Single(await fixture.Db.ExternalWorkOrderApprovalRequests.AsNoTracking().ToListAsync());

        request.ExpectedPreviewKey = preview.PreviewKey;
        request.RecipientEmail = "other@example.test";
        var error = await Assert.ThrowsAsync<ExternalWorkOrderApprovalException>(() =>
            fixture.Service.CreateAsync(fixture.CaseId, request, 7, "Менеджер", CancellationToken.None));
        Assert.Equal("preview_changed", error.Code);
        Assert.Single(fixture.Email.Messages);
        var unchanged = await fixture.Db.ExternalWorkOrderApprovalRequests.AsNoTracking().SingleAsync();
        Assert.Equal("pending", unchanged.Status);

        request.RecipientEmail = preview.RecipientEmail;
        var sent = await fixture.Service.CreateAsync(fixture.CaseId, request, 7, "Менеджер", CancellationToken.None);
        Assert.Equal(preview.Snapshot.Version, sent.Version);
        var opened = await fixture.Service.OpenAsync(sent.PublicId, fixture.Email.Token, CancellationToken.None);
        Assert.Equal(preview.Snapshot.TotalAmount, opened.Snapshot.TotalAmount);
        Assert.Equal(preview.Snapshot.Title, opened.Snapshot.Title);
        var history = await fixture.Service.GetHistoryAsync(fixture.CaseId, null, CancellationToken.None);
        Assert.Equal(new[] { sent.PublicId, first.PublicId }, history.Items.Select(x => x.PublicId));
        Assert.Equal(new[] { "opened", "revoked" }, history.Items.Select(x => x.Status));
        Assert.Equal(first.PublicId, Assert.Single((await fixture.Service.GetHistoryAsync(
            fixture.CaseId, sent.Version, CancellationToken.None)).Items).PublicId);
    }

    [Fact]
    public async Task History_paginates_in_descending_version_order()
    {
        await using var fixture = await Fixture.CreateAsync(enabled: true);
        for (var version = 0; version < 21; version++) await fixture.SendAsync();

        var firstPage = await fixture.Service.GetHistoryAsync(fixture.CaseId, null, CancellationToken.None);
        Assert.Equal(Enumerable.Range(2, 20).Reverse(), firstPage.Items.Select(x => x.Version));
        Assert.Equal(2, firstPage.NextBeforeVersion);
        var secondPage = await fixture.Service.GetHistoryAsync(fixture.CaseId, firstPage.NextBeforeVersion, CancellationToken.None);
        Assert.Equal(1, Assert.Single(secondPage.Items).Version);
        Assert.Null(secondPage.NextBeforeVersion);
    }

    [Fact]
    public async Task New_version_revokes_previous_link()
    {
        await using var fixture = await Fixture.CreateAsync(enabled: true);
        var first = await fixture.SendAsync();
        var firstToken = fixture.Email.Token;
        var second = await fixture.SendAsync();

        Assert.Equal(first.Version + 1, second.Version);
        var requests = await fixture.Db.ExternalWorkOrderApprovalRequests
            .OrderBy(item => item.Version)
            .ToListAsync();
        Assert.Equal("revoked", requests[0].Status);
        Assert.Equal("pending", requests[1].Status);
        await Assert.ThrowsAsync<ExternalWorkOrderApprovalException>(
            () => fixture.Service.OpenAsync(first.PublicId, firstToken, CancellationToken.None));
    }

    [Fact]
    public async Task RevokeRejectsASupersededVersionAndKeepsTheCurrentLinkActive()
    {
        await using var fixture = await Fixture.CreateAsync(enabled: true);
        var first = await fixture.SendAsync();
        var replacement = await fixture.SendAsync();

        var conflict = await Assert.ThrowsAsync<ExternalWorkOrderApprovalException>(() => fixture.Service.RevokeAsync(
            fixture.CaseId, 7, "Менеджер", CancellationToken.None, first.PublicId));

        Assert.Equal("approval_changed", conflict.Code);
        var current = await fixture.Db.ExternalWorkOrderApprovalRequests.AsNoTracking()
            .SingleAsync(item => item.PublicId == replacement.PublicId);
        Assert.Equal("pending", current.Status);
        Assert.Null(current.RevokedAt);
        Assert.True(await fixture.Service.RevokeAsync(fixture.CaseId, 7, "Менеджер", CancellationToken.None, replacement.PublicId));
        Assert.False(await fixture.Service.RevokeAsync(fixture.CaseId, 7, "Менеджер", CancellationToken.None, replacement.PublicId));
    }

    [Fact]
    public async Task Five_invalid_codes_lock_request()
    {
        await using var fixture = await Fixture.CreateAsync(enabled: true);
        var status = await fixture.SendAsync();
        var invalidOtp = fixture.Email.Otp == "000000" ? "999999" : "000000";
        for (var attempt = 0; attempt < 5; attempt++)
        {
            await Assert.ThrowsAsync<ExternalWorkOrderApprovalException>(() =>
                fixture.Service.DecideAsync(
                    status.PublicId,
                    new PublicWorkOrderApprovalDecisionRequest
                    {
                        Token = fixture.Email.Token,
                        Otp = invalidOtp,
                        Decision = "approved",
                    },
                    null,
                    null,
                    CancellationToken.None));
        }

        Assert.Equal("locked", (await fixture.Db.ExternalWorkOrderApprovalRequests.SingleAsync()).Status);
    }

    [Fact]
    public async Task Feature_is_safely_disabled_by_default()
    {
        await using var fixture = await Fixture.CreateAsync(enabled: false);
        var error = await Assert.ThrowsAsync<ExternalWorkOrderApprovalException>(() => fixture.SendAsync());
        Assert.Equal("feature_disabled", error.Code);
        Assert.Empty(await fixture.Db.ExternalWorkOrderApprovalRequests.ToListAsync());
        Assert.Empty(fixture.Email.Messages);
    }

    [Fact]
    public async Task Expired_link_is_persisted_as_expired()
    {
        await using var fixture = await Fixture.CreateAsync(enabled: true);
        var status = await fixture.SendAsync();
        var entity = await fixture.Db.ExternalWorkOrderApprovalRequests.SingleAsync();
        entity.ExpiresAt = DateTime.UtcNow.AddMinutes(-1);
        await fixture.Db.SaveChangesAsync();

        var error = await Assert.ThrowsAsync<ExternalWorkOrderApprovalException>(
            () => fixture.Service.OpenAsync(status.PublicId, fixture.Email.Token, CancellationToken.None));
        Assert.Equal("link_expired", error.Code);
        fixture.Db.ChangeTracker.Clear();
        Assert.Equal("expired", (await fixture.Db.ExternalWorkOrderApprovalRequests.SingleAsync()).Status);
    }

    [Fact]
    public async Task Expiration_worker_processes_due_requests_once()
    {
        await using var fixture = await Fixture.CreateAsync(enabled: true);
        await fixture.SendAsync();
        var entity = await fixture.Db.ExternalWorkOrderApprovalRequests.SingleAsync();
        entity.ExpiresAt = DateTime.UtcNow.AddMinutes(-1);
        await fixture.Db.SaveChangesAsync();

        var services = new ServiceCollection();
        services.AddSingleton(fixture.Db);
        services.AddSingleton<IExternalWorkOrderApprovalNotifier>(fixture.Notifier);
        using var provider = services.BuildServiceProvider();
        var worker = new ExternalWorkOrderApprovalExpirationService(
            provider.GetRequiredService<IServiceScopeFactory>(),
            new FixedOptionsMonitor(new AppFeatureFlagsOptions
            {
                Legal = new LegalFeatureFlagsOptions { ExternalWorkOrderApproval = true },
            }),
            NullLogger<ExternalWorkOrderApprovalExpirationService>.Instance);

        Assert.Equal(1, await worker.RunOnceAsync());
        Assert.Equal(1, fixture.Notifier.ExpiredCount);
        fixture.Db.ChangeTracker.Clear();
        var processed = await fixture.Db.ExternalWorkOrderApprovalRequests.SingleAsync();
        Assert.Equal("expired", processed.Status);
        Assert.NotNull(processed.ExpirationNotificationProcessedAt);

        Assert.Equal(0, await worker.RunOnceAsync());
        Assert.Equal(1, fixture.Notifier.ExpiredCount);
    }

    [Fact]
    public async Task Explicit_attachment_uses_short_lived_grant_and_integrity_check()
    {
        var reader = new RecordingAttachmentReader([]) { Status = ProductStorageReadStatus.Legacy };
        await using var fixture = await Fixture.CreateAsync(enabled: true, productStorageReader: reader);
        var original = "public-document"u8.ToArray();
        var replacement = "different-bytes"u8.ToArray();
        var document = await fixture.AddDocumentAsync("Расчёт.pdf", "application/pdf", original);
        var status = await fixture.Service.CreateAsync(
            fixture.CaseId,
            new CreateExternalWorkOrderApprovalRequest
            {
                RecipientName = "Иван Иванов",
                RecipientEmail = "client@example.test",
                RecipientType = "client",
                DocumentIds = [document.Id],
            },
            7,
            "Менеджер",
            CancellationToken.None);

        var opened = await fixture.Service.OpenAsync(status.PublicId, fixture.Email.Token, CancellationToken.None);
        var attachment = Assert.Single(opened.Snapshot.Attachments);
        Assert.Equal("Расчёт.pdf", attachment.FileName);
        var grant = await fixture.Service.CreateAttachmentGrantAsync(
            status.PublicId,
            attachment.PublicId,
            fixture.Email.Token,
            CancellationToken.None);
        Assert.True(grant.ExpiresAt > DateTime.UtcNow);
        var download = await fixture.Service.DownloadAttachmentAsync(
            status.PublicId,
            attachment.PublicId,
            grant.GrantToken,
            CancellationToken.None);
        var path = fixture.Storage.ResolvePath(document.StoragePath);
        await using (var content = Assert.IsAssignableFrom<FileStream>(download.Content))
        {
            Assert.Equal(0, content.Position);
            if (OperatingSystem.IsLinux())
            {
                File.Move(path, path + ".original");
                await File.WriteAllBytesAsync(path, replacement);
            }
            using var downloaded = new MemoryStream();
            await content.CopyToAsync(downloaded);
            Assert.Equal(original, downloaded.ToArray());
        }

        await File.WriteAllBytesAsync(path, replacement);
        var error = await Assert.ThrowsAsync<ExternalWorkOrderApprovalException>(() =>
            fixture.Service.DownloadAttachmentAsync(
                status.PublicId,
                attachment.PublicId,
                grant.GrantToken,
                CancellationToken.None));
        Assert.Equal("attachment_integrity_error", error.Code);
        File.Delete(path);
        var missing = await Assert.ThrowsAsync<ExternalWorkOrderApprovalException>(() =>
            fixture.Service.DownloadAttachmentAsync(
                status.PublicId,
                attachment.PublicId,
                grant.GrantToken,
                CancellationToken.None));
        Assert.Equal("attachment_unavailable", missing.Code);
        Assert.NotEmpty(reader.Requests);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ManagedAttachmentBindsVerifiedBytesToPreviewAndDownload(bool postgres)
    {
        var original = "managed-a"u8.ToArray();
        var changed = "managed-b"u8.ToArray();
        var reader = new RecordingAttachmentReader(original);
        await using var fixture = await Fixture.CreateAsync(enabled: true,
            postgresTemplate: postgres ? postgresTemplate : null, productStorageReader: reader);
        var document = await fixture.AddDocumentAsync("Расчёт.pdf", "application/pdf", original, saveLegacyFile: false);
        Assert.False(fixture.Storage.Exists(document.StoragePath));

        var request = AttachmentRequest(document.Id);
        var preview = await fixture.Service.PreviewAsync(fixture.CaseId, request, CancellationToken.None);
        var previewAttachment = Assert.Single(preview.Snapshot.Attachments);
        Assert.Equal(document.OriginalFileName, previewAttachment.FileName);
        Assert.Equal(document.ContentType, previewAttachment.ContentType);
        Assert.Equal(original.LongLength, previewAttachment.SizeBytes);
        Assert.Empty(fixture.Email.Messages);
        Assert.False(await fixture.Db.ExternalWorkOrderApprovalRequests.AnyAsync());
        Assert.False(Assert.Single(reader.Streams).CanRead);

        request.ExpectedPreviewKey = preview.PreviewKey;
        reader.Bytes = changed;
        var stale = await Assert.ThrowsAsync<ExternalWorkOrderApprovalException>(() => fixture.Service.CreateAsync(
            fixture.CaseId, request, 7, "Менеджер", CancellationToken.None));
        Assert.Equal("preview_changed", stale.Code);
        Assert.Empty(fixture.Email.Messages);
        Assert.False(await fixture.Db.ExternalWorkOrderApprovalRequests.AnyAsync());
        Assert.All(reader.Streams, stream => Assert.False(stream.CanRead));

        reader.Bytes = original;
        var sent = await fixture.Service.CreateAsync(fixture.CaseId, request, 7, "Менеджер", CancellationToken.None);
        Assert.Equal(preview.Snapshot.Version, sent.Version);
        Assert.Single(fixture.Email.Messages);
        var storedAttachment = await fixture.Db.ExternalWorkOrderApprovalAttachments.AsNoTracking().SingleAsync();
        Assert.Equal(AttachmentChecksum(original), storedAttachment.Sha256.ToLowerInvariant());
        Assert.Equal(original.LongLength, storedAttachment.SizeBytes);
        Assert.All(reader.Streams, stream => Assert.False(stream.CanRead));

        var (attachmentId, grant) = await GrantAttachmentAsync(fixture, sent.PublicId);
        var download = await fixture.Service.DownloadAttachmentAsync(sent.PublicId, attachmentId, grant.GrantToken,
            CancellationToken.None);
        Assert.Equal(document.ContentType, download.ContentType);
        Assert.Equal(document.OriginalFileName, download.FileName);
        await using (var content = Assert.IsAssignableFrom<Stream>(download.Content))
        {
            Assert.Same(reader.Streams[^1], content);
            using var downloaded = new MemoryStream();
            await content.CopyToAsync(downloaded);
            Assert.Equal(original, downloaded.ToArray());
        }

        reader.Bytes = changed;
        var integrity = await Assert.ThrowsAsync<ExternalWorkOrderApprovalException>(() =>
            fixture.Service.DownloadAttachmentAsync(sent.PublicId, attachmentId, grant.GrantToken, CancellationToken.None));
        Assert.Equal("attachment_integrity_error", integrity.Code);
        Assert.All(reader.Streams, stream => Assert.False(stream.CanRead));
        Assert.All(reader.Requests, read => Assert.Equal(
            (LegacyStorageSources.CaseDocuments, (long)document.Id, document.OriginalFileName, document.ContentType), read));
    }

    [Theory]
    [InlineData(ProductStorageReadStatus.Unavailable)]
    [InlineData(ProductStorageReadStatus.Deleted)]
    public async Task UnavailableManagedAttachmentCannotUseStaleLegacyBytes(ProductStorageReadStatus status)
    {
        var bytes = "same bytes exist in an old local file"u8.ToArray();
        var reader = new RecordingAttachmentReader(bytes) { Status = status };
        await using var fixture = await Fixture.CreateAsync(enabled: true, productStorageReader: reader);
        var document = await fixture.AddDocumentAsync("Расчёт.pdf", "application/pdf", bytes);
        Assert.True(fixture.Storage.Exists(document.StoragePath));
        var request = AttachmentRequest(document.Id);

        var previewError = await Assert.ThrowsAsync<ExternalWorkOrderApprovalException>(() =>
            fixture.Service.PreviewAsync(fixture.CaseId, request, CancellationToken.None));
        var sendError = await Assert.ThrowsAsync<ExternalWorkOrderApprovalException>(() => fixture.Service.CreateAsync(
            fixture.CaseId, request, 7, "Менеджер", CancellationToken.None));
        Assert.Equal("validation_error", previewError.Code);
        Assert.Equal(previewError.Code, sendError.Code);
        Assert.Empty(fixture.Email.Messages);
        Assert.False(await fixture.Db.ExternalWorkOrderApprovalRequests.AnyAsync());

        reader.Status = ProductStorageReadStatus.Available;
        var sent = await fixture.Service.CreateAsync(fixture.CaseId, request, 7, "Менеджер", CancellationToken.None);
        var (attachmentId, grant) = await GrantAttachmentAsync(fixture, sent.PublicId);
        reader.Status = status;

        var unavailable = await Assert.ThrowsAsync<ExternalWorkOrderApprovalException>(() =>
            fixture.Service.DownloadAttachmentAsync(sent.PublicId, attachmentId, grant.GrantToken, CancellationToken.None));
        Assert.Equal("attachment_unavailable", unavailable.Code);
        Assert.True(fixture.Storage.Exists(document.StoragePath));
        Assert.All(reader.Streams, stream => Assert.False(stream.CanRead));
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(true, false)]
    [InlineData(false, true)]
    public async Task ManagedAttachmentRechecksLiveGrantAndDisposesDeniedStream(bool postgres, bool cancel)
    {
        var bytes = "managed content"u8.ToArray();
        var reader = new RecordingAttachmentReader(bytes);
        await using var fixture = await Fixture.CreateAsync(enabled: true,
            postgresTemplate: postgres ? postgresTemplate : null, productStorageReader: reader);
        var document = await fixture.AddDocumentAsync("Расчёт.pdf", "application/pdf", bytes, saveLegacyFile: false);
        var sent = await fixture.Service.CreateAsync(fixture.CaseId, AttachmentRequest(document.Id),
            7, "Менеджер", CancellationToken.None);
        var (attachmentId, grant) = await GrantAttachmentAsync(fixture, sent.PublicId);

        var reads = reader.Requests.Count;
        var wrongAttachment = await Assert.ThrowsAsync<ExternalWorkOrderApprovalException>(() => fixture.Service
            .DownloadAttachmentAsync(sent.PublicId, Guid.NewGuid(), grant.GrantToken, CancellationToken.None));
        var wrongApproval = await Assert.ThrowsAsync<ExternalWorkOrderApprovalException>(() => fixture.Service
            .DownloadAttachmentAsync(Guid.NewGuid(), attachmentId, grant.GrantToken, CancellationToken.None));
        Assert.Equal("attachment_unavailable", wrongAttachment.Code);
        Assert.Equal("attachment_unavailable", wrongApproval.Code);
        Assert.Equal(reads, reader.Requests.Count);

        using var cancellation = new CancellationTokenSource();
        reader.BeforeReturnAsync = async () =>
        {
            if (cancel)
            {
                cancellation.Cancel();
                return;
            }
            await using var otherDb = fixture.OpenAnotherContext();
            Assert.Equal(1, await otherDb.ExternalWorkOrderApprovalRequests.Where(item => item.PublicId == sent.PublicId)
                .ExecuteUpdateAsync(set => set.SetProperty(item => item.Status, "revoked")));
        };

        if (cancel)
        {
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => fixture.Service
                .DownloadAttachmentAsync(sent.PublicId, attachmentId, grant.GrantToken, cancellation.Token));
        }
        else
        {
            var revoked = await Assert.ThrowsAsync<ExternalWorkOrderApprovalException>(() => fixture.Service
                .DownloadAttachmentAsync(sent.PublicId, attachmentId, grant.GrantToken, CancellationToken.None));
            Assert.Equal("attachment_unavailable", revoked.Code);
        }
        Assert.Equal(reads + 1, reader.Requests.Count);
        Assert.False(reader.Streams[^1].CanRead);

        if (!cancel)
        {
            var revokedBeforeRead = await Assert.ThrowsAsync<ExternalWorkOrderApprovalException>(() => fixture.Service
                .DownloadAttachmentAsync(sent.PublicId, attachmentId, grant.GrantToken, CancellationToken.None));
            Assert.Equal("attachment_unavailable", revokedBeforeRead.Code);
            Assert.Equal(reads + 1, reader.Requests.Count);
        }
    }

    private static CreateExternalWorkOrderApprovalRequest AttachmentRequest(int documentId) => new()
    {
        RecipientName = "Иван Иванов",
        RecipientEmail = "client@example.test",
        DocumentIds = [documentId]
    };

    private static async Task<(Guid AttachmentId, PublicWorkOrderAttachmentGrantDto Grant)> GrantAttachmentAsync(
        Fixture fixture, Guid publicId)
    {
        var opened = await fixture.Service.OpenAsync(publicId, fixture.Email.Token, CancellationToken.None);
        var attachmentId = Assert.Single(opened.Snapshot.Attachments).PublicId;
        var grant = await fixture.Service.CreateAttachmentGrantAsync(publicId, attachmentId, fixture.Email.Token,
            CancellationToken.None);
        return (attachmentId, grant);
    }

    private static string AttachmentChecksum(byte[] content) => Convert.ToHexString(SHA256.HashData(content)).ToLowerInvariant();

    [Fact]
    public async Task Attachment_from_another_case_is_rejected()
    {
        var reader = new RecordingAttachmentReader("private"u8.ToArray());
        await using var fixture = await Fixture.CreateAsync(enabled: true, productStorageReader: reader);
        var anotherCase = new ClientCase
        {
            ClientId = await fixture.Db.Clients.Select(client => client.Id).SingleAsync(),
            Title = "Чужое дело",
            CaseNumber = "X-2",
        };
        fixture.Db.ClientCases.Add(anotherCase);
        await fixture.Db.SaveChangesAsync();
        var document = await fixture.AddDocumentAsync(
            "Чужой.pdf",
            "application/pdf",
            "private"u8.ToArray(),
            anotherCase.Id);

        var request = AttachmentRequest(document.Id);
        var previewError = await Assert.ThrowsAsync<ExternalWorkOrderApprovalException>(() =>
            fixture.Service.PreviewAsync(fixture.CaseId, request, CancellationToken.None));
        var sendError = await Assert.ThrowsAsync<ExternalWorkOrderApprovalException>(() => fixture.Service.CreateAsync(
            fixture.CaseId, request, 7, "Менеджер", CancellationToken.None));
        Assert.Equal("validation_error", previewError.Code);
        Assert.Equal(previewError.Code, sendError.Code);
        Assert.Empty(reader.Requests);
        Assert.Empty(await fixture.Db.ExternalWorkOrderApprovalRequests.ToListAsync());
    }

    private sealed class Fixture : IAsyncDisposable
    {
        private readonly SqliteConnection? _connection;
        private readonly PostgreSqlModelTemplate.DatabaseLease? _databaseLease;

        private Fixture(
            SqliteConnection? connection,
            PostgreSqlModelTemplate.DatabaseLease? databaseLease,
            PaymentContext db,
            RecordingEmailService email,
            ExternalWorkOrderApprovalService service,
            RecordingNotifier notifier,
            RecordingMaxOutbox maxOutbox,
            string storageRoot,
            ICaseDocumentStorage storage,
            int caseId)
        {
            _connection = connection;
            _databaseLease = databaseLease;
            Db = db;
            Email = email;
            Service = service;
            Notifier = notifier;
            MaxOutbox = maxOutbox;
            StorageRoot = storageRoot;
            Storage = storage;
            CaseId = caseId;
        }

        public PaymentContext Db { get; }
        public RecordingEmailService Email { get; }
        public ExternalWorkOrderApprovalService Service { get; }
        public RecordingNotifier Notifier { get; }
        public RecordingMaxOutbox MaxOutbox { get; }
        public string StorageRoot { get; }
        public ICaseDocumentStorage Storage { get; }
        public int CaseId { get; }

        public static async Task<Fixture> CreateAsync(bool enabled, bool withMax = false, IInterceptor? interceptor = null,
            PostgreSqlModelTemplate? postgresTemplate = null, IProductStorageReader? productStorageReader = null)
        {
            var databaseLease = postgresTemplate is null ? null : await postgresTemplate.CreateDatabaseAsync();
            SqliteConnection? connection = null;
            PaymentContext db;
            if (databaseLease is null)
            {
                connection = new SqliteConnection($"Data Source={Guid.NewGuid():N};Mode=Memory;Cache=Shared;Pooling=False");
                await connection.OpenAsync();
                var options = new DbContextOptionsBuilder<PaymentContext>().UseSqlite(connection);
                if (interceptor is not null) options.AddInterceptors(interceptor);
                db = new PaymentContext(options.Options);
                await db.Database.EnsureCreatedAsync();
            }
            else
            {
                db = CreatePostgresContext(databaseLease.ConnectionString, interceptor);
            }

            var client = new Client { Name = "Тестовый клиент", Email = "client@example.test" };
            var clientCase = new ClientCase
            {
                Client = client,
                Title = "Тестовое дело",
                CaseNumber = "A-1",
            };
            var workOrder = new ClientCaseWorkOrder
            {
                ClientCase = clientCase,
                Title = "Заказ-наряд",
                Notes = "Внутренняя заметка",
                TotalAmount = 15_000m,
                Items =
                [
                    new ClientCaseWorkOrderItem
                    {
                        ServiceName = "Подготовка заявления",
                        Description = "Публичное описание",
                        ExecutorName = "Секретный исполнитель",
                        Quantity = 1,
                        UnitPrice = 15_000m,
                        TotalAmount = 15_000m,
                    },
                ],
            };
            db.ClientCaseWorkOrders.Add(workOrder);
            await db.SaveChangesAsync();

            var email = new RecordingEmailService();
            var storageRoot = Path.Combine(Path.GetTempPath(), $"payplanner-work-order-{Guid.NewGuid():N}");
            var configuration = new ConfigurationBuilder()
                .AddInMemoryCollection(new Dictionary<string, string?>
                {
                    ["App:FrontendUrl"] = "https://crm.example.test",
                    ["App:OrganizationName"] = "Тестовая компания",
                    [ApplicationFileStoragePaths.RootPathConfigurationKey] = storageRoot,
                })
                .Build();
            var storage = new LocalCaseDocumentStorage(configuration: configuration);
            var dataProtection = DataProtectionProvider.Create(
                new DirectoryInfo(Path.Combine(storageRoot, "keys")));
            var flags = new FixedOptionsMonitor(new AppFeatureFlagsOptions
            {
                Legal = new LegalFeatureFlagsOptions { ExternalWorkOrderApproval = enabled },
            });
            var notifier = new RecordingNotifier();
            var maxOutbox = new RecordingMaxOutbox();
            var service = new ExternalWorkOrderApprovalService(
                db,
                email,
                configuration,
                flags,
                notifier,
                documentStorage: storage,
                dataProtectionProvider: dataProtection,
                maxOutbox: withMax ? maxOutbox : null,
                productStorageReader: productStorageReader);
            return new Fixture(connection, databaseLease, db, email, service, notifier, maxOutbox, storageRoot, storage, clientCase.Id);
        }

        private static PostgreSqlPaymentContext CreatePostgresContext(string connectionString, IInterceptor? interceptor = null)
        {
            var options = new DbContextOptionsBuilder<PostgreSqlPaymentContext>().UseNpgsql(connectionString);
            if (interceptor is not null) options.AddInterceptors(interceptor);
            return new PostgreSqlPaymentContext(options.Options);
        }

        public PaymentContext OpenAnotherContext()
            => _databaseLease is null
                ? new PaymentContext(new DbContextOptionsBuilder<PaymentContext>().UseSqlite(_connection!.ConnectionString).Options)
                : CreatePostgresContext(_databaseLease.ConnectionString);

        public ExternalWorkOrderApprovalService ServiceFor(PaymentContext db, RecordingEmailService? email = null)
            => new(db, email ?? Email, new ConfigurationBuilder().Build(),
                new FixedOptionsMonitor(new AppFeatureFlagsOptions
                {
                    Legal = new LegalFeatureFlagsOptions { ExternalWorkOrderApproval = true },
                }),
                Notifier);

        public async Task<ClientCaseDocument> AddDocumentAsync(
            string fileName,
            string contentType,
            byte[] content,
            int? clientCaseId = null,
            bool saveLegacyFile = true)
        {
            var ownerCaseId = clientCaseId ?? CaseId;
            var storedName = $"{Guid.NewGuid():N}{Path.GetExtension(fileName)}";
            var storagePath = Storage.BuildRelativePath(ownerCaseId, storedName);
            if (saveLegacyFile)
            {
                await Storage.SaveAsync(storagePath, content, CancellationToken.None);
            }
            var document = new ClientCaseDocument
            {
                ClientCaseId = ownerCaseId,
                DocumentKey = Guid.NewGuid().ToString("N"),
                OriginalFileName = fileName,
                StoredFileName = storedName,
                StoragePath = storagePath,
                ContentType = contentType,
                SizeBytes = content.LongLength,
                DocumentType = "Приложение",
                Status = "Готов",
                UploadedByName = "Тест",
            };
            Db.ClientCaseDocuments.Add(document);
            await Db.SaveChangesAsync();
            return document;
        }

        public Task<ExternalWorkOrderApprovalStatusDto> SendAsync(CancellationToken ct = default)
            => Service.CreateAsync(
                CaseId,
                new CreateExternalWorkOrderApprovalRequest
                {
                    RecipientName = "Иван Иванов",
                    RecipientEmail = "client@example.test",
                    RecipientType = "client",
                },
                7,
                "Менеджер",
                ct);

        public async ValueTask DisposeAsync()
        {
            await Db.DisposeAsync();
            if (_connection is not null) await _connection.DisposeAsync();
            if (_databaseLease is not null) await _databaseLease.DisposeAsync();
            if (Directory.Exists(StorageRoot))
            {
                Directory.Delete(StorageRoot, recursive: true);
            }
        }
    }

    private sealed class PauseDecisionSave : SaveChangesInterceptor
    {
        public TaskCompletionSource Reached { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource Release { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public override async ValueTask<InterceptionResult<int>> SavingChangesAsync(
            DbContextEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            if (eventData.Context!.ChangeTracker.Entries<ExternalWorkOrderApprovalRequest>()
                .Any(entry => entry.State == EntityState.Modified && entry.Entity.Status == "approved"))
            {
                Reached.TrySetResult();
                await Release.Task.WaitAsync(cancellationToken);
            }
            return result;
        }
    }

    private sealed class RecordingAttachmentReader(byte[] bytes) : IProductStorageReader
    {
        private readonly Guid _objectId = Guid.NewGuid();

        public byte[] Bytes { get; set; } = bytes;
        public ProductStorageReadStatus Status { get; set; } = ProductStorageReadStatus.Available;
        public Func<Task>? BeforeReturnAsync { get; set; }
        public List<MemoryStream> Streams { get; } = [];
        public List<(string Source, long FileId, string LogicalName, string ContentType)> Requests { get; } = [];

        public async Task<ProductStorageReadResult> OpenReadAsync(string source, long fileId, string logicalName,
            string contentType, CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Requests.Add((source, fileId, logicalName, contentType));
            if (Status != ProductStorageReadStatus.Available)
            {
                return new(Status);
            }

            var content = Bytes;
            var stream = new MemoryStream(content, writable: false);
            Streams.Add(stream);
            try
            {
                if (BeforeReturnAsync is not null)
                {
                    await BeforeReturnAsync();
                }
                return new(Status, new StorageObjectReadResult(_objectId, 1, contentType, logicalName, content.LongLength,
                    stream, "synthetic", AttachmentChecksum(content)));
            }
            catch
            {
                await stream.DisposeAsync();
                throw;
            }
        }
    }

    private sealed class RecordingNotifier : IExternalWorkOrderApprovalNotifier
    {
        public int DecisionCount { get; private set; }
        public int ExpiredCount { get; private set; }

        public Task NotifyDecisionAsync(
            ExternalWorkOrderApprovalRequest request,
            ClientCaseWorkOrder workOrder,
            CancellationToken ct = default)
        {
            DecisionCount++;
            return Task.CompletedTask;
        }

        public Task NotifyExpiredAsync(
            ExternalWorkOrderApprovalRequest request,
            ClientCaseWorkOrder workOrder,
            CancellationToken ct = default)
        {
            ExpiredCount++;
            return Task.CompletedTask;
        }
    }

    private sealed class RecordingMaxOutbox : IMaxOutboxService
    {
        public List<MaxQueueRequest> Requests { get; } = [];

        public Task<MaxOutboxMessage> QueueAsync(MaxQueueRequest request, CancellationToken ct)
        {
            Requests.Add(request);
            return Task.FromResult(new MaxOutboxMessage());
        }

        public Task<bool> RetryAsync(Guid publicId, int? actorUserId, string actorName, CancellationToken ct)
            => Task.FromResult(false);
    }

    private sealed class FixedOptionsMonitor : IOptionsMonitor<AppFeatureFlagsOptions>
    {
        public FixedOptionsMonitor(AppFeatureFlagsOptions value) => CurrentValue = value;
        public AppFeatureFlagsOptions CurrentValue { get; }
        public AppFeatureFlagsOptions Get(string? name) => CurrentValue;
        public IDisposable? OnChange(Action<AppFeatureFlagsOptions, string?> listener) => null;
    }

    private sealed class RecordingEmailService : IEmailService
    {
        public List<string> Messages { get; } = [];
        public string Token { get; private set; } = string.Empty;
        public string Otp { get; private set; } = string.Empty;
        public Func<Task>? SendCallback { get; set; }

        public Task SendEmailAsync(
            string toEmail,
            string subject,
            string body,
            bool isHtml = false,
            CancellationToken cancellationToken = default,
            EmailSendSettings? settings = null)
        {
            Messages.Add(body);
            var link = Regex.Match(body, @"#token=([^""&<]+)", RegexOptions.CultureInvariant);
            Token = Uri.UnescapeDataString(link.Groups[1].Value);
            Otp = Regex.Match(body, @">(\d{6})</strong>", RegexOptions.CultureInvariant).Groups[1].Value;
            return SendCallback?.Invoke() ?? Task.CompletedTask;
        }

        public Task SendRegistrationPendingEmailAsync(string toEmail, string fullName) => Task.CompletedTask;
        public Task SendRegistrationApprovedEmailAsync(string toEmail, string fullName) => Task.CompletedTask;
        public Task SendRegistrationRejectedEmailAsync(string toEmail, string fullName, string? reason) => Task.CompletedTask;
        public Task SendAdminNewRegistrationNotificationAsync(string adminEmail, string newUserFullName, string newUserEmail) => Task.CompletedTask;
        public Task SendEmailWithAttachmentAsync(string toEmail, string subject, string body, string attachmentFileName, byte[] attachmentBytes, string attachmentContentType) => Task.CompletedTask;
    }
}
