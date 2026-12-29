using System.Net;
using System.Net.Http.Json;
using System.Security.Claims;
using System.Text;
using System.Text.Encodings.Web;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class GoogleCalendarSyncServiceTests
{
    private sealed class ReviewActorHandler(IOptionsMonitor<AuthenticationSchemeOptions> options, ILoggerFactory logger, UrlEncoder encoder)
        : AuthenticationHandler<AuthenticationSchemeOptions>(options, logger, encoder)
    {
        protected override Task<AuthenticateResult> HandleAuthenticateAsync()
        {
            if (!Request.Headers.TryGetValue("X-Review-Actor", out var actor))
                return Task.FromResult(AuthenticateResult.NoResult());
            var identity = new ClaimsIdentity([new Claim(ClaimTypes.NameIdentifier, actor.ToString())], Scheme.Name);
            return Task.FromResult(AuthenticateResult.Success(new AuthenticationTicket(new ClaimsPrincipal(identity), Scheme.Name)));
        }
    }

    // Each request uses a fresh context over the same in-memory SQLite connection.
    private static TestServer ReviewServer(GoogleReviewSample sample) =>
        new(new WebHostBuilder().UseEnvironment("Testing")
            .ConfigureServices(services =>
            {
                services.AddScoped(_ => CreateAdditionalContext(sample.Db));
                services.AddScoped<IGoogleCalendarSyncService>(sp => CreateService(
                    sp.GetRequiredService<PaymentContext>(), new FakeHttpClientFactory(sample.Remote)));
                services.AddAuthentication("ReviewActor").AddScheme<AuthenticationSchemeOptions, ReviewActorHandler>("ReviewActor", _ => { });
                services.AddAuthorization();
                services.AddControllers().AddApplicationPart(typeof(GoogleCalendarController).Assembly);
            }).Configure(app =>
            {
                app.UseApiErrorContract(app.ApplicationServices.GetRequiredService<IWebHostEnvironment>());
                app.UseRouting();
                app.UseAuthentication();
                app.UseAuthorization();
                app.UseEndpoints(endpoints => endpoints.MapControllers());
            }));

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task GoogleReviewHttp_RequiresAnExplicitChoiceAndReplaysItOnce(bool accept)
    {
        await using var db = await CreateContextAsync();
        var sample = await CreateGoogleReviewAsync(db);
        var proposal = await sample.ImportAsync();
        var reads = sample.Remote.EventReads;
        using var server = ReviewServer(sample);
        using var client = server.CreateClient();
        client.DefaultRequestHeaders.Add("X-Review-Actor", sample.User.Id.ToString());
        var path = $"/api/google-calendar/changes/{proposal.Id}/decision";
        foreach (var json in new[] { "", "null", "{}", """{"accept":false}""", """{"accept":true,"crmVersion":null}""" })
        {
            using var content = new StringContent(json, Encoding.UTF8, "application/json");
            using var invalid = await client.PostAsync(path, content);
            Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);
        }
        using var missing = await client.PostAsJsonAsync(path, new { proposal.CrmVersion });
        using var unspecified = await client.PostAsJsonAsync(path, new { accept = (bool?)null, proposal.CrmVersion });
        Assert.Equal(HttpStatusCode.BadRequest, missing.StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, unspecified.StatusCode);
        Assert.Equal(reads, sample.Remote.EventReads);
        await sample.AssertHeldAsync();

        for (var attempt = 0; attempt < 2; attempt++)
        {
            using var response = await client.PostAsJsonAsync(path, new { accept, proposal.CrmVersion });
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            var status = Assert.IsType<GoogleCalendarStatusDto>(await response.Content.ReadFromJsonAsync<GoogleCalendarStatusDto>());
            Assert.Empty(status.PendingChanges);
            Assert.DoesNotContain(status.RecentLogs, log => log.Id == proposal.Id);
        }
        using var opposite = await client.PostAsJsonAsync(path, new { accept = !accept, proposal.CrmVersion });
        Assert.Equal(HttpStatusCode.Conflict, opposite.StatusCode);
        Assert.Equal(accept ? "accepted" : "rejected", (await db.GoogleCalendarSyncLogs.AsNoTracking().SingleAsync(log => log.Id == proposal.Id)).Status);
        Assert.Equal(accept ? sample.Proposed : sample.DueAt, (await db.TaskJournalItems.AsNoTracking().SingleAsync()).DueAt);
        Assert.Equal(reads + 1, sample.Remote.EventReads);
        Assert.Empty(sample.Remote.EventWrites);
    }

    [Fact]
    public async Task GoogleReviewHttp_DeniesAnonymousMissingStaleAndUnavailableChangesAndRevokedEdit()
    {
        await using var db = await CreateContextAsync();
        var sample = await CreateGoogleReviewAsync(db);
        var proposal = await sample.ImportAsync();
        var reads = sample.Remote.EventReads;
        using var server = ReviewServer(sample);
        using var client = server.CreateClient();
        var path = $"/api/google-calendar/changes/{proposal.Id}/decision";
        var decision = new { accept = true, proposal.CrmVersion };
        using var guest = await client.PostAsJsonAsync(path, decision);
        Assert.Equal(HttpStatusCode.Unauthorized, guest.StatusCode);
        client.DefaultRequestHeaders.Add("X-Review-Actor", sample.User.Id.ToString());
        using var unknown = await client.PostAsJsonAsync("/api/google-calendar/changes/2147483647/decision", decision);
        Assert.Equal(HttpStatusCode.NotFound, unknown.StatusCode);
        using var stale = await client.PostAsJsonAsync(path, new { accept = true, crmVersion = proposal.CrmVersion.AddSeconds(-1) });
        Assert.Equal(HttpStatusCode.Conflict, stale.StatusCode);
        Assert.Equal("GoogleCalendarChangeOutdated", (await stale.Content.ReadFromJsonAsync<ProblemDetails>())?.Title);
        Assert.Equal(reads, sample.Remote.EventReads);

        sample.Remote.DenyRead = true;
        using var unavailable = await client.PostAsJsonAsync(path, decision);
        Assert.Equal(HttpStatusCode.ServiceUnavailable, unavailable.StatusCode);
        Assert.Equal("GoogleCalendarReviewUnavailable", (await unavailable.Content.ReadFromJsonAsync<ProblemDetails>())?.Title);
        sample.Remote.DenyRead = false;
        Assert.Equal(1, await db.RolePermissions.Where(row => row.RoleId == sample.User.RoleId && row.Section == RolePermissionCatalog.Calendar)
            .ExecuteUpdateAsync(update => update.SetProperty(row => row.CanEdit, false)));
        using var forbidden = await client.PostAsJsonAsync(path, decision);
        Assert.Equal(HttpStatusCode.Forbidden, forbidden.StatusCode);
        Assert.Equal(reads + 1, sample.Remote.EventReads);
        Assert.Equal("pending", (await db.GoogleCalendarSyncLogs.AsNoTracking().SingleAsync(log => log.Id == proposal.Id)).Status);
        await sample.AssertHeldAsync();
    }
}
