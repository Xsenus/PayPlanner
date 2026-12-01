using System.Security.Claims;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Data.Sqlite;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Options;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Notifications;
using PayPlanner.Api.Services.Storage;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class ClientPortalServiceTests
{
    [Fact]
    public async Task Feature_is_safely_disabled()
    {
        await using var fixture = await Fixture.CreateAsync(enabled: false);
        var error = await Assert.ThrowsAsync<ClientPortalException>(() => fixture.CreateAccessAsync(1, fixture.Client1Id, fixture.Case1Id));
        Assert.Equal("feature_disabled", error.Code);
        var invitationError = await Assert.ThrowsAsync<ClientPortalException>(() =>
            fixture.Service.CreateLoginInvitationAsync(1, fixture.Case1Id, 7, "Администратор", CancellationToken.None));
        Assert.Equal("feature_disabled", invitationError.Code);
        Assert.Empty(await fixture.Db.ClientPortalAccounts.ToListAsync());
    }

    [Fact]
    public async Task Staff_preview_of_draft_permissions_works_with_client_login_disabled()
    {
        await using var fixture = await Fixture.CreateAsync(enabled: false);
        var own = new ClientCaseDocument { ClientCaseId = fixture.Case1Id, OriginalFileName = "Клиентский документ.pdf", DocumentKey = "own" };
        var other = new ClientCaseDocument { ClientCaseId = fixture.Case2Id, OriginalFileName = "Чужой документ.pdf", DocumentKey = "other" };
        fixture.Db.ClientCaseDocuments.AddRange(own, other);
        await fixture.Db.SaveChangesAsync();

        var preview = await fixture.Service.PreviewCaseAsync(fixture.Case1Id,
            new ClientPortalCasePreviewRequest { CanViewDocuments = true, DocumentIds = [own.Id, other.Id] },
            7, "Администратор", CancellationToken.None);

        Assert.NotNull(preview);
        Assert.Equal("Дело 1", preview.Title);
        Assert.Equal("Клиентский документ.pdf", Assert.Single(preview.Documents).Name);
        Assert.Empty(preview.Invoices);
        Assert.Empty(await fixture.Db.ClientPortalAccounts.ToListAsync());
        Assert.Empty(await fixture.Db.ClientPortalCaseGrants.ToListAsync());
        Assert.Empty(await fixture.Db.ClientPortalLoginChallenges.ToListAsync());
        Assert.Empty(await fixture.Db.ClientPortalSessions.ToListAsync());
        Assert.Empty(fixture.Email.Subjects);
        var audit = Assert.Single(await fixture.Db.ObjectAuditEvents.Where(item => item.Action == "ClientPortalPreview").ToListAsync());
        Assert.Equal("client-case", audit.ObjectType);
        Assert.Equal(fixture.Case1Id, audit.ObjectId);
        Assert.Equal(7, audit.ActorUserId);
    }

    [Fact]
    public async Task Staff_preview_of_saved_access_enforces_the_case_grant()
    {
        await using var fixture = await Fixture.CreateAsync(enabled: true);
        var account = await fixture.CreateAccessAsync(1, fixture.Client1Id, fixture.Case1Id);
        var document = new ClientCaseDocument { ClientCaseId = fixture.Case1Id, OriginalFileName = "Внутренний документ.pdf", DocumentKey = "private" };
        fixture.Db.ClientCaseDocuments.Add(document);
        await fixture.Db.SaveChangesAsync();

        var request = new ClientPortalCasePreviewRequest { AccountId = account.Id, CanViewDocuments = true, DocumentIds = [document.Id] };
        Assert.Null(await fixture.Service.PreviewCaseAsync(fixture.Case2Id, request, 7, "Администратор", CancellationToken.None));
        var preview = await fixture.Service.PreviewCaseAsync(fixture.Case1Id, request, 7, "Администратор", CancellationToken.None);
        Assert.NotNull(preview);
        Assert.Equal(account.Grants.Single().CasePublicId, preview.PublicId);
        Assert.Empty(preview.Documents);
        await fixture.Service.RevokeCaseAccessAsync(account.Id, fixture.Case1Id, 7, null, CancellationToken.None);
        Assert.Null(await fixture.Service.PreviewCaseAsync(fixture.Case1Id, request, 7, "Администратор", CancellationToken.None));
        Assert.Single(await fixture.Db.ObjectAuditEvents.Where(item => item.Action == "ClientPortalPreview").ToListAsync());
    }

    [Fact]
    public async Task Case_due_date_requires_deadline_permission_in_the_list_detail_and_previews()
    {
        await using var fixture = await Fixture.CreateAsync(enabled: true);
        var ct = CancellationToken.None;
        var dueDate = new DateTime(2030, 11, 15, 0, 0, 0, DateTimeKind.Utc);
        var clientCase = await fixture.Db.ClientCases.SingleAsync(item => item.Id == fixture.Case1Id, ct);
        clientCase.DueDate = dueDate;
        await fixture.Db.SaveChangesAsync(ct);

        Task<ClientPortalAdminAccountDto> SaveRepresentativeAsync(string email, bool canViewDeadlines)
            => fixture.Service.CreateOrUpdateAccessAsync(new ClientPortalAccessRequest
            {
                Email = email,
                DisplayName = "Представитель",
                AccountType = "representative",
                ClientCaseId = fixture.Case1Id,
                CanViewCaseSummary = true,
                CanViewDeadlines = canViewDeadlines,
            }, 7, "Администратор", ct);

        async Task AssertDatesAsync(ClientPortalAdminAccountDto account, DateTime? expected)
        {
            var session = new ClientPortalSessionContext(account.Id, account.PublicId, account.DisplayName, account.Email);
            var item = Assert.Single((await fixture.Service.GetHomeAsync(session, 1, 20, ct)).Items);
            Assert.Equal("Дело 1", item.Title);
            Assert.Equal(expected, item.DueDate);

            var detail = await fixture.Service.GetCaseAsync(session, account.Grants.Single().CasePublicId, ct);
            Assert.NotNull(detail);
            Assert.Equal(expected, detail.DueDate);

            var savedPreview = await fixture.Service.PreviewCaseAsync(fixture.Case1Id,
                new ClientPortalCasePreviewRequest { AccountId = account.Id, CanViewDeadlines = expected is null },
                7, "Администратор", ct);
            Assert.NotNull(savedPreview);
            Assert.Equal(expected, savedPreview.DueDate);
        }

        var first = await SaveRepresentativeAsync("first-representative@example.test", true);
        var second = await SaveRepresentativeAsync("second-representative@example.test", false);
        await AssertDatesAsync(first, dueDate);
        await AssertDatesAsync(second, null);

        await SaveRepresentativeAsync(first.Email, false);
        await AssertDatesAsync(first, null);

        var draft = new ClientPortalCasePreviewRequest();
        var draftPreview = await fixture.Service.PreviewCaseAsync(fixture.Case1Id, draft, 7, "Администратор", ct);
        Assert.NotNull(draftPreview);
        Assert.Null(draftPreview.DueDate);
        draft.CanViewDeadlines = true;
        draftPreview = await fixture.Service.PreviewCaseAsync(fixture.Case1Id, draft, 7, "Администратор", ct);
        Assert.NotNull(draftPreview);
        Assert.Equal(dueDate, draftPreview.DueDate);
    }

    [Fact]
    public async Task Magic_link_and_otp_are_single_use_and_create_session()
    {
        await using var fixture = await Fixture.CreateAsync(enabled: true);
        var account = await fixture.CreateAccessAsync(1, fixture.Client1Id, fixture.Case1Id);
        var challenge = await fixture.Service.SendLoginAsync(account.Id, CancellationToken.None);
        var preview = await fixture.Service.PreviewLoginAsync(challenge.ChallengeId, fixture.Email.Token, CancellationToken.None);
        Assert.Equal("Клиент 1", preview.DisplayName);

        var session = await fixture.Service.VerifyLoginAsync(
            challenge.ChallengeId, fixture.Email.Token, fixture.Email.Otp, "127.0.0.1", "test", CancellationToken.None);
        Assert.NotNull(await fixture.Service.ResolveSessionAsync(session.SessionToken, null, null, CancellationToken.None));
        Assert.Contains("Новый вход в клиентский кабинет", fixture.Email.Subjects);

        var replay = await Assert.ThrowsAsync<ClientPortalException>(() =>
            fixture.Service.VerifyLoginAsync(challenge.ChallengeId, fixture.Email.Token, fixture.Email.Otp, null, null, CancellationToken.None));
        Assert.Equal("link_unavailable", replay.Code);
    }

    [Fact]
    public async Task Logged_out_session_token_cannot_be_reused_and_logout_all_revokes_other_sessions()
    {
        await using var fixture = await Fixture.CreateAsync(enabled: true);
        var ct = CancellationToken.None;
        var account = await fixture.CreateAccessAsync(1, fixture.Client1Id, fixture.Case1Id);
        async Task<string> SignInAsync()
        {
            var challenge = await fixture.Service.SendLoginAsync(account.Id, ct);
            var session = await fixture.Service.VerifyLoginAsync(
                challenge.ChallengeId, fixture.Email.Token, fixture.Email.Otp, null, null, ct);
            return session.SessionToken;
        }

        var first = await SignInAsync();
        var second = await SignInAsync();
        await fixture.Service.RevokeSessionAsync(first, all: false, ct);
        Assert.Null(await fixture.Service.ResolveSessionAsync(first, null, null, ct));
        Assert.NotNull(await fixture.Service.ResolveSessionAsync(second, null, null, ct));

        var third = await SignInAsync();
        await fixture.Service.RevokeSessionAsync(second, all: true, ct);
        Assert.Null(await fixture.Service.ResolveSessionAsync(second, null, null, ct));
        Assert.Null(await fixture.Service.ResolveSessionAsync(third, null, null, ct));
    }

    [Fact]
    public async Task Resend_from_case_requires_saved_access_and_retires_the_previous_link()
    {
        await using var fixture = await Fixture.CreateAsync(enabled: true);
        var account = await fixture.CreateAccessAsync(1, fixture.Client1Id, fixture.Case1Id);
        var noGrant = await Assert.ThrowsAsync<ClientPortalException>(() =>
            fixture.Service.SendLoginAsync(account.Id, CancellationToken.None, fixture.Case2Id));
        Assert.Equal("grant_not_found", noGrant.Code);
        Assert.Empty(fixture.Email.Subjects);

        var first = await fixture.Service.SendLoginAsync(account.Id, CancellationToken.None, fixture.Case1Id);
        var firstToken = fixture.Email.Token;
        var replacement = await fixture.Service.SendLoginAsync(account.Id, CancellationToken.None, fixture.Case1Id);
        Assert.NotEqual(first.ChallengeId, replacement.ChallengeId);
        var oldLink = await Assert.ThrowsAsync<ClientPortalException>(() =>
            fixture.Service.PreviewLoginAsync(first.ChallengeId, firstToken, CancellationToken.None));
        Assert.Equal("link_unavailable", oldLink.Code);
        var valid = await fixture.Service.PreviewLoginAsync(replacement.ChallengeId, fixture.Email.Token, CancellationToken.None);
        Assert.Equal("Клиент 1", valid.DisplayName);
        Assert.Single(await fixture.Db.ClientPortalLoginChallenges.Where(item => item.RevokedAt == null).ToListAsync());
        var audit = await fixture.Service.GetCaseAuditAsync(fixture.Case1Id, CancellationToken.None);
        Assert.Equal(2, audit.Count(item => item.EventType == "login_sent"));
    }

    [Fact]
    public async Task Manual_invitation_works_once_without_sending_email_and_is_audited()
    {
        await using var fixture = await Fixture.CreateAsync(enabled: true);
        var account = await fixture.CreateAccessAsync(1, fixture.Client1Id, fixture.Case1Id);

        var invitation = await fixture.Service.CreateLoginInvitationAsync(account.Id, fixture.Case1Id, 7, "Администратор", CancellationToken.None);

        Assert.Empty(fixture.Email.Subjects);
        Assert.Matches("^[0-9]{6}$", invitation.Code);
        var url = new Uri(invitation.LoginUrl);
        var challengeId = Guid.Parse(url.Segments[^1]);
        var token = Uri.UnescapeDataString(url.Fragment["#token=".Length..]);
        var challenge = await fixture.Db.ClientPortalLoginChallenges.AsNoTracking().SingleAsync();
        Assert.Equal(challenge.PublicId, challengeId);
        Assert.Equal(challenge.CreatedAt.AddHours(2), invitation.ExpiresAt);
        Assert.Equal(64, challenge.TokenHash.Length);
        Assert.Equal(64, challenge.OtpHash.Length);
        Assert.DoesNotContain(token, challenge.TokenHash, StringComparison.Ordinal);
        var audit = await fixture.Service.GetCaseAuditAsync(fixture.Case1Id, CancellationToken.None);
        Assert.Single(audit, entry => entry.EventType == "login_prepared");
        var staffAudit = await fixture.Db.ObjectAuditEvents.SingleAsync(entry => entry.Action == "ClientPortalLoginPrepared");
        Assert.Equal(7, staffAudit.ActorUserId);
        Assert.Equal(fixture.Case1Id, staffAudit.ObjectId);
        Assert.DoesNotContain(token, staffAudit.MetadataJson ?? "", StringComparison.Ordinal);
        Assert.DoesNotContain(invitation.Code, staffAudit.MetadataJson ?? "", StringComparison.Ordinal);

        var session = await fixture.Service.VerifyLoginAsync(
            challengeId, token, invitation.Code, null, null, CancellationToken.None);
        Assert.NotNull(await fixture.Service.ResolveSessionAsync(session.SessionToken, null, null, CancellationToken.None));
        var replay = await Assert.ThrowsAsync<ClientPortalException>(() =>
            fixture.Service.VerifyLoginAsync(challengeId, token, invitation.Code, null, null, CancellationToken.None));
        Assert.Equal("link_unavailable", replay.Code);
    }

    [Fact]
    public async Task Manual_invitation_requires_matching_access_and_replaces_an_unused_email_invitation()
    {
        await using var fixture = await Fixture.CreateAsync(enabled: true);
        var account = await fixture.CreateAccessAsync(1, fixture.Client1Id, fixture.Case1Id);
        var sent = await fixture.Service.SendLoginAsync(account.Id, CancellationToken.None, fixture.Case1Id);
        var emailToken = fixture.Email.Token;

        var noGrant = await Assert.ThrowsAsync<ClientPortalException>(() =>
            fixture.Service.CreateLoginInvitationAsync(account.Id, fixture.Case2Id, 7, "Администратор", CancellationToken.None));
        Assert.Equal("grant_not_found", noGrant.Code);
        await fixture.Service.PreviewLoginAsync(sent.ChallengeId, emailToken, CancellationToken.None);

        await fixture.Service.CreateLoginInvitationAsync(account.Id, fixture.Case1Id, 7, "Администратор", CancellationToken.None);
        var oldLink = await Assert.ThrowsAsync<ClientPortalException>(() =>
            fixture.Service.PreviewLoginAsync(sent.ChallengeId, emailToken, CancellationToken.None));
        Assert.Equal("link_unavailable", oldLink.Code);
        Assert.Single(fixture.Email.Subjects);

        await fixture.Service.RevokeCaseAccessAsync(account.Id, fixture.Case1Id, 7, null, CancellationToken.None);
        var revoked = await Assert.ThrowsAsync<ClientPortalException>(() =>
            fixture.Service.CreateLoginInvitationAsync(account.Id, fixture.Case1Id, 7, "Администратор", CancellationToken.None));
        Assert.Equal("account_unavailable", revoked.Code);
    }

    [Fact]
    public async Task Concurrent_confirmation_of_a_manual_invitation_creates_one_session()
    {
        await using var fixture = await Fixture.CreateAsync(enabled: true);
        var account = await fixture.CreateAccessAsync(1, fixture.Client1Id, fixture.Case1Id);
        var invitation = await fixture.Service.CreateLoginInvitationAsync(account.Id, fixture.Case1Id, 7, "Администратор", CancellationToken.None);
        var url = new Uri(invitation.LoginUrl);
        var challengeId = Guid.Parse(url.Segments[^1]);
        var token = Uri.UnescapeDataString(url.Fragment["#token=".Length..]);

        await using var firstDb = fixture.OpenSecondContext();
        await using var secondDb = fixture.OpenSecondContext();
        var firstService = fixture.CreateService(firstDb, new RecordingEmailService());
        var secondService = fixture.CreateService(secondDb, new RecordingEmailService());
        var start = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        async Task<string> ConfirmAsync(ClientPortalService service)
        {
            await start.Task;
            try
            {
                await service.VerifyLoginAsync(challengeId, token, invitation.Code, null, null, CancellationToken.None);
                return "confirmed";
            }
            catch (ClientPortalException ex)
            {
                return ex.Code;
            }
        }

        var first = ConfirmAsync(firstService);
        var second = ConfirmAsync(secondService);
        start.SetResult();
        Assert.Equal(new[] { "confirmed", "link_unavailable" }, (await Task.WhenAll(first, second)).OrderBy(item => item));
        Assert.Single(await fixture.Db.ClientPortalSessions.AsNoTracking().ToListAsync());
    }

    [Fact]
    public async Task Manual_invitation_requires_current_approved_admin_and_an_existing_case()
    {
        await using var fixture = await Fixture.CreateAsync(enabled: true);
        var account = await fixture.CreateAccessAsync(1, fixture.Client1Id, fixture.Case1Id);
        var staff = new User
        {
            Email = "staff@example.test",
            FullName = "Сотрудник",
            Role = new Role { Name = "employee" },
            IsApproved = true,
        };
        fixture.Db.Users.Add(staff);
        await fixture.Db.SaveChangesAsync();
        var controller = new ClientPortalAdminController(fixture.Service, fixture.Db)
        {
            ControllerContext = new ControllerContext
            {
                HttpContext = new DefaultHttpContext
                {
                    User = new ClaimsPrincipal(new ClaimsIdentity(
                    [
                        new Claim(ClaimTypes.NameIdentifier, staff.Id.ToString()),
                        new Claim(ClaimTypes.Role, "admin"),
                    ], "Test")),
                },
            },
        };

        Assert.IsType<ForbidResult>((await controller.CreateLoginInvitation(fixture.Case1Id, account.Id, CancellationToken.None)).Result);
        staff.Role = new Role { Name = "admin" };
        staff.IsApproved = false;
        await fixture.Db.SaveChangesAsync();
        Assert.IsType<ForbidResult>((await controller.CreateLoginInvitation(fixture.Case1Id, account.Id, CancellationToken.None)).Result);
        Assert.Empty(await fixture.Db.ClientPortalLoginChallenges.ToListAsync());

        staff.IsApproved = true;
        await fixture.Db.SaveChangesAsync();
        Assert.IsType<NotFoundResult>((await controller.CreateLoginInvitation(int.MaxValue, account.Id, CancellationToken.None)).Result);
        Assert.IsType<OkObjectResult>((await controller.CreateLoginInvitation(fixture.Case1Id, account.Id, CancellationToken.None)).Result);
        Assert.Single(await fixture.Db.ClientPortalLoginChallenges.ToListAsync());
    }

    [Fact]
    public async Task Five_invalid_codes_lock_challenge()
    {
        await using var fixture = await Fixture.CreateAsync(enabled: true);
        var account = await fixture.CreateAccessAsync(1, fixture.Client1Id, fixture.Case1Id);
        var challenge = await fixture.Service.SendLoginAsync(account.Id, CancellationToken.None);
        var badOtp = fixture.Email.Otp == "000000" ? "999999" : "000000";

        for (var attempt = 0; attempt < 5; attempt++)
        {
            await Assert.ThrowsAsync<ClientPortalException>(() =>
                fixture.Service.VerifyLoginAsync(challenge.ChallengeId, fixture.Email.Token, badOtp, null, null, CancellationToken.None));
        }

        Assert.NotNull((await fixture.Db.ClientPortalLoginChallenges.SingleAsync()).RevokedAt);
    }

    [Fact]
    public async Task Account_cannot_enumerate_another_clients_case()
    {
        await using var fixture = await Fixture.CreateAsync(enabled: true);
        var first = await fixture.CreateAccessAsync(1, fixture.Client1Id, fixture.Case1Id);
        var second = await fixture.CreateAccessAsync(2, fixture.Client2Id, fixture.Case2Id);
        var firstSession = new ClientPortalSessionContext(first.Id, first.PublicId, first.DisplayName, first.Email);

        var ownGrant = first.Grants.Single().CasePublicId;
        var otherGrant = second.Grants.Single().CasePublicId;
        Assert.NotNull(await fixture.Service.GetCaseAsync(firstSession, ownGrant, CancellationToken.None));
        Assert.Null(await fixture.Service.GetCaseAsync(firstSession, otherGrant, CancellationToken.None));
        Assert.Single((await fixture.Service.GetHomeAsync(firstSession, 1, 20, CancellationToken.None)).Items);
        Assert.Single((await fixture.Service.GetHomeAsync(firstSession, 1, 20, CancellationToken.None, "Дело 1")).Items);
        Assert.Empty((await fixture.Service.GetHomeAsync(firstSession, 1, 20, CancellationToken.None, "Дело 2")).Items);
        Assert.Single((await fixture.Service.GetHomeAsync(firstSession, 1, 20, CancellationToken.None, status: "open")).Items);
        Assert.Empty((await fixture.Service.GetHomeAsync(firstSession, 1, 20, CancellationToken.None, status: "unknown")).Items);
    }

    [Fact]
    public async Task Client_access_must_match_case_owner_and_revocation_invalidates_sessions()
    {
        await using var fixture = await Fixture.CreateAsync(enabled: true);
        var mismatch = await Assert.ThrowsAsync<ClientPortalException>(() =>
            fixture.CreateAccessAsync(1, fixture.Client1Id, fixture.Case2Id));
        Assert.Equal("access_mismatch", mismatch.Code);

        var account = await fixture.CreateAccessAsync(1, fixture.Client1Id, fixture.Case1Id);
        var challenge = await fixture.Service.SendLoginAsync(account.Id, CancellationToken.None);
        var session = await fixture.Service.VerifyLoginAsync(
            challenge.ChallengeId, fixture.Email.Token, fixture.Email.Otp, null, null, CancellationToken.None);
        await fixture.Service.RevokeAccountAsync(account.Id, 7, "Администратор", "Тест", CancellationToken.None);
        Assert.Null(await fixture.Service.ResolveSessionAsync(session.SessionToken, null, null, CancellationToken.None));
    }

    [Fact]
    public async Task Revoking_one_representative_grant_keeps_other_case_and_session()
    {
        await using var fixture = await Fixture.CreateAsync(enabled: true);
        var request = new ClientPortalAccessRequest
        {
            Email = "representative@example.test",
            DisplayName = "Представитель",
            AccountType = "representative",
            ClientCaseId = fixture.Case1Id,
            CanViewCaseSummary = true,
        };
        var account = await fixture.Service.CreateOrUpdateAccessAsync(request, 7, "Администратор", CancellationToken.None);
        request.ClientCaseId = fixture.Case2Id;
        account = await fixture.Service.CreateOrUpdateAccessAsync(request, 7, "Администратор", CancellationToken.None);
        var challenge = await fixture.Service.SendLoginAsync(account.Id, CancellationToken.None);
        var session = await fixture.Service.VerifyLoginAsync(
            challenge.ChallengeId, fixture.Email.Token, fixture.Email.Otp, null, null, CancellationToken.None);

        await fixture.Service.RevokeCaseAccessAsync(account.Id, fixture.Case1Id, 7, "Тест", CancellationToken.None);

        var context = await fixture.Service.ResolveSessionAsync(session.SessionToken, null, null, CancellationToken.None);
        Assert.NotNull(context);
        var home = await fixture.Service.GetHomeAsync(context!, 1, 20, CancellationToken.None);
        Assert.Single(home.Items);
        Assert.Equal("Дело 2", home.Items[0].Title);
    }

    [Fact]
    public async Task Legal_entity_client_access_must_match_legal_case_owner()
    {
        await using var fixture = await Fixture.CreateAsync(enabled: true);
        var legalEntity = new LegalEntity { ShortName = "ООО Тест" };
        var legalCase = new ClientCase { LegalEntity = legalEntity, Title = "Дело организации", CaseNumber = "Ю-1" };
        fixture.Db.ClientCases.Add(legalCase);
        await fixture.Db.SaveChangesAsync();

        var account = await fixture.Service.CreateOrUpdateAccessAsync(new ClientPortalAccessRequest
        {
            Email = "director@example.test",
            DisplayName = "Директор",
            AccountType = "client",
            LegalEntityId = legalEntity.Id,
            ClientCaseId = legalCase.Id,
            CanViewCaseSummary = true,
        }, 7, "Администратор", CancellationToken.None);
        Assert.Equal(legalEntity.Id, account.LegalEntityId);

        var mismatch = await Assert.ThrowsAsync<ClientPortalException>(() =>
            fixture.Service.CreateOrUpdateAccessAsync(new ClientPortalAccessRequest
            {
                Email = "other@example.test",
                DisplayName = "Другой клиент",
                AccountType = "client",
                ClientId = fixture.Client1Id,
                ClientCaseId = legalCase.Id,
                CanViewCaseSummary = true,
            }, 7, "Администратор", CancellationToken.None));
        Assert.Equal("access_mismatch", mismatch.Code);
    }

    [Fact]
    public async Task Document_download_requires_account_bound_short_lived_grant()
    {
        await using var fixture = await Fixture.CreateAsync(enabled: true);
        var bytes = "portal-document"u8.ToArray();
        var storedName = $"{Guid.NewGuid():N}.pdf";
        var storagePath = fixture.Storage.BuildRelativePath(fixture.Case1Id, storedName);
        await fixture.Storage.SaveAsync(storagePath, bytes, CancellationToken.None);
        var document = new ClientCaseDocument
        {
            ClientCaseId = fixture.Case1Id,
            DocumentKey = Guid.NewGuid().ToString("N"),
            OriginalFileName = "Документ.pdf",
            StoredFileName = storedName,
            StoragePath = storagePath,
            ContentType = "application/pdf",
            SizeBytes = bytes.LongLength,
            DocumentType = "Документ",
            Status = "Готов",
            UploadedByName = "Тест",
        };
        fixture.Db.ClientCaseDocuments.Add(document);
        await fixture.Db.SaveChangesAsync();
        var account = await fixture.Service.CreateOrUpdateAccessAsync(new ClientPortalAccessRequest
        {
            Email = "documents@example.test",
            DisplayName = "Клиент с документом",
            AccountType = "client",
            ClientId = fixture.Client1Id,
            ClientCaseId = fixture.Case1Id,
            CanViewCaseSummary = true,
            CanViewDocuments = true,
            DocumentIds = [document.Id],
        }, 7, "Администратор", CancellationToken.None);
        var context = new ClientPortalSessionContext(account.Id, account.PublicId, account.DisplayName, account.Email);
        var publicDocumentId = await fixture.Db.ClientPortalDocumentGrants.Select(item => item.PublicId).SingleAsync();

        var grant = await fixture.Service.CreateDocumentGrantAsync(context, publicDocumentId, CancellationToken.None);
        Assert.NotNull(grant);
        var download = await fixture.Service.GetDocumentAsync(context, publicDocumentId, grant!.GrantToken, CancellationToken.None);
        Assert.NotNull(download);
        Assert.Equal("portal-document", await File.ReadAllTextAsync(download!.FullPath));

        var otherContext = context with { AccountId = account.Id + 100 };
        Assert.Null(await fixture.Service.GetDocumentAsync(otherContext, publicDocumentId, grant.GrantToken, CancellationToken.None));
        Assert.Null(await fixture.Service.GetDocumentAsync(context, publicDocumentId, grant.GrantToken + "x", CancellationToken.None));
        await fixture.Service.RevokeCaseAccessAsync(account.Id, fixture.Case1Id, 7, "Проверка отзыва", CancellationToken.None);
        Assert.Null(await fixture.Service.CreateDocumentGrantAsync(context, publicDocumentId, CancellationToken.None));
        Assert.Null(await fixture.Service.GetDocumentAsync(context, publicDocumentId, grant.GrantToken, CancellationToken.None));
    }

    [Fact]
    public async Task Managed_document_download_returns_verified_stream_without_legacy_file()
    {
        var ct = CancellationToken.None;
        await using var fixture = await Fixture.CreateAsync(enabled: true);
        var (document, session, publicId, grant) = await fixture.CreateDocumentDownloadAsync();
        using var stream = new MemoryStream("verified managed document"u8.ToArray(), writable: false);
        var reader = new RecordingProductStorageReader(new(ProductStorageReadStatus.Available, ManagedFile(document, stream)));
        var service = fixture.CreateService(fixture.Db, fixture.Email, reader);

        Assert.False(fixture.Storage.Exists(document.StoragePath));
        var result = await service.GetDocumentAsync(session, publicId, grant.GrantToken, ct);

        Assert.NotNull(result);
        Assert.Same(stream, result.Content);
        Assert.Equal(string.Empty, result.FullPath);
        Assert.Equal(document.OriginalFileName, result.FileName);
        Assert.Equal(document.ContentType, result.ContentType);
        using var downloaded = new MemoryStream();
        await stream.CopyToAsync(downloaded, ct);
        Assert.Equal("verified managed document"u8.ToArray(), downloaded.ToArray());
        Assert.Equal((LegacyStorageSources.CaseDocuments, (long)document.Id, document.OriginalFileName, document.ContentType),
            Assert.Single(reader.Calls));
        Assert.Equal(1, await fixture.Db.ClientPortalAuditEvents.CountAsync(item => item.EventType == "document_downloaded", ct));
    }

    [Theory]
    [InlineData(ProductStorageReadStatus.Legacy)]
    [InlineData(ProductStorageReadStatus.Deleted)]
    [InlineData(ProductStorageReadStatus.Unavailable)]
    [InlineData(ProductStorageReadStatus.Available)]
    public async Task Product_reader_status_controls_legacy_document_fallback(ProductStorageReadStatus status)
    {
        var ct = CancellationToken.None;
        await using var fixture = await Fixture.CreateAsync(enabled: true);
        var (document, session, publicId, grant) = await fixture.CreateDocumentDownloadAsync(saveLegacy: true);
        var reader = new RecordingProductStorageReader(new(status));
        var service = fixture.CreateService(fixture.Db, fixture.Email, reader);

        Assert.True(fixture.Storage.Exists(document.StoragePath));
        if (status is ProductStorageReadStatus.Available or ProductStorageReadStatus.Unavailable)
        {
            var error = await Assert.ThrowsAsync<ClientPortalException>(() => service.GetDocumentAsync(session, publicId, grant.GrantToken, ct));
            Assert.Equal("document_unavailable", error.Code);
        }
        else
        {
            var download = await service.GetDocumentAsync(session, publicId, grant.GrantToken, ct);
            if (status == ProductStorageReadStatus.Legacy)
            {
                Assert.NotNull(download);
                Assert.Null(download.Content);
                Assert.Equal("legacy portal document", await File.ReadAllTextAsync(download.FullPath, ct));
            }
            else
            {
                Assert.Null(download);
            }
        }

        Assert.Single(reader.Calls);
        var auditCount = await fixture.Db.ClientPortalAuditEvents.CountAsync(item => item.EventType == "document_downloaded", ct);
        Assert.Equal(status == ProductStorageReadStatus.Legacy ? 1 : 0, auditCount);
    }

    [Fact]
    public async Task Managed_document_download_rejects_invalid_grant_and_identity_before_opening_storage()
    {
        var ct = CancellationToken.None;
        await using var fixture = await Fixture.CreateAsync(enabled: true);
        var (document, session, publicId, grant) = await fixture.CreateDocumentDownloadAsync();
        var reader = new RecordingProductStorageReader(new(ProductStorageReadStatus.Legacy));
        var service = fixture.CreateService(fixture.Db, fixture.Email, reader);

        Assert.Null(await service.GetDocumentAsync(session with { AccountId = session.AccountId + 1 }, publicId, grant.GrantToken, ct));
        Assert.Null(await service.GetDocumentAsync(session with { AccountPublicId = Guid.NewGuid() }, publicId, grant.GrantToken, ct));
        Assert.Null(await service.GetDocumentAsync(session, Guid.NewGuid(), grant.GrantToken, ct));
        Assert.Null(await service.GetDocumentAsync(session, publicId, grant.GrantToken + "x", ct));
        var expired = DataProtectionProvider.Create(new DirectoryInfo(Path.Combine(fixture.StorageRoot, "keys")))
            .CreateProtector("PayPlanner.ClientPortal.DocumentGrant.v1")
            .ToTimeLimitedDataProtector()
            .Protect(JsonSerializer.Serialize(new ClientPortalDocumentGrantPayload(session.AccountId, publicId)), DateTimeOffset.UtcNow.AddMinutes(-1));
        Assert.Null(await service.GetDocumentAsync(session, publicId, expired, ct));

        await using (var writer = fixture.OpenSecondContext())
        {
            var moved = await writer.ClientCaseDocuments.SingleAsync(item => item.Id == document.Id, ct);
            moved.ClientCaseId = fixture.Case2Id;
            await writer.SaveChangesAsync(ct);
        }
        Assert.Null(await service.GetDocumentAsync(session, publicId, grant.GrantToken, ct));

        await using (var writer = fixture.OpenSecondContext())
        {
            (await writer.ClientCaseDocuments.SingleAsync(item => item.Id == document.Id, ct)).ClientCaseId = fixture.Case1Id;
            (await writer.ClientPortalSessions.SingleAsync(ct)).RevokedAt = DateTime.UtcNow;
            await writer.SaveChangesAsync(ct);
        }
        Assert.Null(await service.GetDocumentAsync(session, publicId, grant.GrantToken, ct));
        Assert.Empty(reader.Calls);
        Assert.False(await fixture.Db.ClientPortalAuditEvents.AnyAsync(item => item.EventType == "document_downloaded", ct));
    }

    [Theory]
    [InlineData("session", ProductStorageReadStatus.Available)]
    [InlineData("account", ProductStorageReadStatus.Available)]
    [InlineData("case", ProductStorageReadStatus.Available)]
    [InlineData("document", ProductStorageReadStatus.Available)]
    [InlineData("document-case", ProductStorageReadStatus.Available)]
    [InlineData("document-name", ProductStorageReadStatus.Available)]
    [InlineData("document", ProductStorageReadStatus.Legacy)]
    public async Task Document_download_rechecks_live_authority_after_opening_storage(string change, ProductStorageReadStatus status)
    {
        var ct = CancellationToken.None;
        await using var fixture = await Fixture.CreateAsync(enabled: true);
        var (document, session, publicId, grant) = await fixture.CreateDocumentDownloadAsync(saveLegacy: true);
        using var stream = new MemoryStream("verified managed document"u8.ToArray(), writable: false);
        var file = status == ProductStorageReadStatus.Available ? ManagedFile(document, stream) : null;
        var reader = new RecordingProductStorageReader(new(status, file), async () =>
        {
            await Task.Yield();
            await using var writer = fixture.OpenSecondContext();
            var now = DateTime.UtcNow;
            switch (change)
            {
                case "session":
                    (await writer.ClientPortalSessions.SingleAsync(ct)).RevokedAt = now;
                    break;
                case "account":
                    (await writer.ClientPortalAccounts.SingleAsync(ct)).IsActive = false;
                    break;
                case "case":
                    (await writer.ClientPortalCaseGrants.SingleAsync(ct)).CanViewDocuments = false;
                    break;
                case "document":
                    (await writer.ClientPortalDocumentGrants.SingleAsync(ct)).RevokedAt = now;
                    break;
                case "document-case":
                    (await writer.ClientCaseDocuments.SingleAsync(ct)).ClientCaseId = fixture.Case2Id;
                    break;
                case "document-name":
                    (await writer.ClientCaseDocuments.SingleAsync(ct)).OriginalFileName = "Новая версия.pdf";
                    break;
                default:
                    throw new InvalidOperationException($"Unknown synthetic access change {change}.");
            }
            await writer.SaveChangesAsync(ct);
        });
        var service = fixture.CreateService(fixture.Db, fixture.Email, reader);

        Assert.Null(await service.GetDocumentAsync(session, publicId, grant.GrantToken, ct));

        Assert.Single(reader.Calls);
        if (file is not null) Assert.False(stream.CanRead);
        Assert.False(await fixture.Db.ClientPortalAuditEvents.AnyAsync(item => item.EventType == "document_downloaded", ct));
    }

    [Fact]
    public async Task Managed_document_download_releases_stream_when_recheck_is_cancelled()
    {
        await using var fixture = await Fixture.CreateAsync(enabled: true);
        var (document, session, publicId, grant) = await fixture.CreateDocumentDownloadAsync();
        using var cancellation = new CancellationTokenSource();
        using var stream = new MemoryStream("verified managed document"u8.ToArray(), writable: false);
        var reader = new RecordingProductStorageReader(new(ProductStorageReadStatus.Available, ManagedFile(document, stream)), () =>
        {
            cancellation.Cancel();
            return Task.CompletedTask;
        });
        var service = fixture.CreateService(fixture.Db, fixture.Email, reader);

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => service.GetDocumentAsync(session, publicId, grant.GrantToken, cancellation.Token));

        Assert.False(stream.CanRead);
        Assert.False(await fixture.Db.ClientPortalAuditEvents.AnyAsync(item => item.EventType == "document_downloaded"));
    }

    private static StorageObjectReadResult ManagedFile(ClientCaseDocument document, Stream content)
        => new(Guid.NewGuid(), 1, document.ContentType, document.OriginalFileName, content.Length, content, "local");

    private sealed class RecordingProductStorageReader(ProductStorageReadResult result, Func<Task>? onOpen = null) : IProductStorageReader
    {
        public List<(string Source, long Id, string Name, string ContentType)> Calls { get; } = [];

        public async Task<ProductStorageReadResult> OpenReadAsync(string source, long fileId, string logicalName, string contentType,
            CancellationToken cancellationToken)
        {
            Calls.Add((source, fileId, logicalName, contentType));
            if (onOpen is not null) await onOpen();
            return result;
        }
    }

    [Fact]
    public async Task Backup_restore_preserves_revoked_access_and_audit_history()
    {
        await using var fixture = await Fixture.CreateAsync(enabled: true);
        var account = await fixture.CreateAccessAsync(1, fixture.Client1Id, fixture.Case1Id);
        await fixture.Service.RevokeAccountAsync(account.Id, 7, "Администратор", "Проверка хранения", CancellationToken.None);

        await using var restored = await fixture.BackupAndRestoreAsync();

        var restoredAccount = await restored.ClientPortalAccounts.AsNoTracking().SingleAsync();
        Assert.False(restoredAccount.IsActive);
        Assert.NotNull(restoredAccount.RevokedAt);
        Assert.True(await restored.ClientPortalCaseGrants.AsNoTracking().AnyAsync(item => item.RevokedAt != null));
        Assert.Contains(
            await restored.ClientPortalAuditEvents.AsNoTracking().Select(item => item.EventType).ToListAsync(),
            action => action == "account_revoked");
    }

    private sealed class Fixture : IAsyncDisposable
    {
        private readonly SqliteConnection _connection;
        private readonly IConfiguration _configuration;
        private readonly FixedOptionsMonitor _flags;

        private Fixture(SqliteConnection connection, PaymentContext db, bool enabled, string storageRoot)
        {
            _connection = connection;
            Db = db;
            StorageRoot = storageRoot;
            _configuration = new ConfigurationBuilder()
                .AddInMemoryCollection(new Dictionary<string, string?>
                {
                    ["App:FrontendUrl"] = "https://crm.example.test",
                    [ApplicationFileStoragePaths.RootPathConfigurationKey] = storageRoot,
                })
                .Build();
            _flags = new FixedOptionsMonitor(new AppFeatureFlagsOptions
            {
                Legal = new LegalFeatureFlagsOptions { ClientPortal = enabled },
            });
            Storage = new LocalCaseDocumentStorage(configuration: _configuration);
            Email = new RecordingEmailService();
            Service = CreateService(db, Email);
        }

        public PaymentContext Db { get; }
        public RecordingEmailService Email { get; }
        public ClientPortalService Service { get; }
        public string StorageRoot { get; }
        public ICaseDocumentStorage Storage { get; }
        public int Client1Id { get; private set; }
        public int Client2Id { get; private set; }
        public int Case1Id { get; private set; }
        public int Case2Id { get; private set; }

        public static async Task<Fixture> CreateAsync(bool enabled)
        {
            var connection = new SqliteConnection($"Data Source=client-portal-{Guid.NewGuid():N};Mode=Memory;Cache=Shared;Pooling=False");
            await connection.OpenAsync();
            var db = new PaymentContext(new DbContextOptionsBuilder<PaymentContext>().UseSqlite(connection).Options);
            await db.Database.EnsureCreatedAsync();
            var client1 = new Client { Name = "Клиент 1", Email = "one@example.test" };
            var client2 = new Client { Name = "Клиент 2", Email = "two@example.test" };
            var case1 = new ClientCase { Client = client1, Title = "Дело 1", CaseNumber = "1" };
            var case2 = new ClientCase { Client = client2, Title = "Дело 2", CaseNumber = "2" };
            db.ClientCases.AddRange(case1, case2);
            await db.SaveChangesAsync();

            var storageRoot = Path.Combine(Path.GetTempPath(), $"payplanner-client-portal-{Guid.NewGuid():N}");
            return new Fixture(connection, db, enabled, storageRoot)
            {
                Client1Id = client1.Id,
                Client2Id = client2.Id,
                Case1Id = case1.Id,
                Case2Id = case2.Id,
            };
        }

        public PaymentContext OpenSecondContext()
            => new(new DbContextOptionsBuilder<PaymentContext>().UseSqlite(_connection.ConnectionString).Options);

        public ClientPortalService CreateService(PaymentContext db, RecordingEmailService email, IProductStorageReader? productStorageReader = null)
            => new(db, email, _configuration, _flags, Storage,
                DataProtectionProvider.Create(new DirectoryInfo(Path.Combine(StorageRoot, "keys"))), productStorageReader);

        public async Task<(ClientCaseDocument Document, ClientPortalSessionContext Session, Guid PublicId, ClientPortalDocumentGrantDto Grant)>
            CreateDocumentDownloadAsync(bool saveLegacy = false)
        {
            var ct = CancellationToken.None;
            var storedName = $"{Guid.NewGuid():N}.pdf";
            var storagePath = Storage.BuildRelativePath(Case1Id, storedName);
            if (saveLegacy) await Storage.SaveAsync(storagePath, "legacy portal document"u8.ToArray(), ct);
            var document = new ClientCaseDocument
            {
                ClientCaseId = Case1Id,
                DocumentKey = Guid.NewGuid().ToString("N"),
                OriginalFileName = "Документ.pdf",
                StoredFileName = storedName,
                StoragePath = storagePath,
                ContentType = "application/pdf",
                SizeBytes = "verified managed document"u8.Length,
                DocumentType = "Документ",
                Status = "Готов",
                UploadedByName = "Тест",
            };
            Db.ClientCaseDocuments.Add(document);
            await Db.SaveChangesAsync(ct);
            var account = await Service.CreateOrUpdateAccessAsync(new ClientPortalAccessRequest
            {
                Email = "managed-portal@example.test",
                DisplayName = "Клиент с документом",
                AccountType = "client",
                ClientId = Client1Id,
                ClientCaseId = Case1Id,
                CanViewCaseSummary = true,
                CanViewDocuments = true,
                DocumentIds = [document.Id],
            }, 7, "Администратор", ct);
            var challenge = await Service.SendLoginAsync(account.Id, ct);
            var login = await Service.VerifyLoginAsync(challenge.ChallengeId, Email.Token, Email.Otp, null, null, ct);
            var session = await Service.ResolveSessionAsync(login.SessionToken, null, null, ct);
            Assert.NotNull(session);
            var publicId = await Db.ClientPortalDocumentGrants.Select(item => item.PublicId).SingleAsync(ct);
            var before = DateTime.UtcNow;
            var grant = await Service.CreateDocumentGrantAsync(session, publicId, ct);
            Assert.NotNull(grant);
            Assert.InRange(grant.ExpiresAt, before.AddMinutes(5), DateTime.UtcNow.AddMinutes(5));
            return (document, session, publicId, grant);
        }

        public Task<ClientPortalAdminAccountDto> CreateAccessAsync(int suffix, int clientId, int caseId)
            => Service.CreateOrUpdateAccessAsync(new ClientPortalAccessRequest
            {
                Email = $"client{suffix}@example.test",
                DisplayName = $"Клиент {suffix}",
                AccountType = "client",
                ClientId = clientId,
                ClientCaseId = caseId,
                CanViewCaseSummary = true,
                CanViewDeadlines = true,
            }, 7, "Администратор", CancellationToken.None);

        public async Task<PaymentContext> BackupAndRestoreAsync()
        {
            Directory.CreateDirectory(StorageRoot);
            var backupPath = Path.Combine(StorageRoot, "client-portal-backup.sqlite");
            await using (var backup = new SqliteConnection($"Data Source={backupPath};Pooling=False"))
            {
                await backup.OpenAsync();
                ((SqliteConnection)Db.Database.GetDbConnection()).BackupDatabase(backup);
            }

            var restoredConnection = new SqliteConnection("Data Source=:memory:");
            await restoredConnection.OpenAsync();
            await using (var backup = new SqliteConnection($"Data Source={backupPath};Mode=ReadOnly;Pooling=False"))
            {
                await backup.OpenAsync();
                backup.BackupDatabase(restoredConnection);
            }

            return new PaymentContext(
                new DbContextOptionsBuilder<PaymentContext>()
                    .UseSqlite(restoredConnection, contextOwnsConnection: true)
                    .Options);
        }

        public async ValueTask DisposeAsync()
        {
            await Db.DisposeAsync();
            await _connection.DisposeAsync();
            if (Directory.Exists(StorageRoot)) Directory.Delete(StorageRoot, recursive: true);
        }
    }

    private sealed class FixedOptionsMonitor(AppFeatureFlagsOptions value) : IOptionsMonitor<AppFeatureFlagsOptions>
    {
        public AppFeatureFlagsOptions CurrentValue { get; } = value;
        public AppFeatureFlagsOptions Get(string? name) => CurrentValue;
        public IDisposable? OnChange(Action<AppFeatureFlagsOptions, string?> listener) => null;
    }

    private sealed class RecordingEmailService : IEmailService
    {
        public string Token { get; private set; } = string.Empty;
        public string Otp { get; private set; } = string.Empty;
        public List<string> Subjects { get; } = [];
        public Task SendEmailAsync(string toEmail, string subject, string body, bool isHtml = false, CancellationToken cancellationToken = default, EmailSendSettings? settings = null)
        {
            Subjects.Add(subject);
            var tokenMatch = Regex.Match(body, @"#token=([^""&<]+)");
            var otpMatch = Regex.Match(body, @">(\d{6})</strong>");
            if (tokenMatch.Success) Token = Uri.UnescapeDataString(tokenMatch.Groups[1].Value);
            if (otpMatch.Success) Otp = otpMatch.Groups[1].Value;
            return Task.CompletedTask;
        }
        public Task SendRegistrationPendingEmailAsync(string toEmail, string fullName) => Task.CompletedTask;
        public Task SendRegistrationApprovedEmailAsync(string toEmail, string fullName) => Task.CompletedTask;
        public Task SendRegistrationRejectedEmailAsync(string toEmail, string fullName, string? reason) => Task.CompletedTask;
        public Task SendAdminNewRegistrationNotificationAsync(string adminEmail, string newUserFullName, string newUserEmail) => Task.CompletedTask;
        public Task SendEmailWithAttachmentAsync(string toEmail, string subject, string body, string attachmentFileName, byte[] attachmentBytes, string attachmentContentType) => Task.CompletedTask;
    }
}
