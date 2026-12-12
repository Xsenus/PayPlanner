using System.Net;
using System.Net.Http.Headers;
using System.Text;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Notifications;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class RussianSmsProviderTests
{
    [Fact]
    public async Task CredentialBackfill_ProtectsLegacyPlaintextTokenAndIsIdempotent()
    {
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        var options = new DbContextOptionsBuilder<PaymentContext>()
            .UseSqlite(connection)
            .Options;
        await using var context = new PaymentContext(options, useObjectAuditModel: false);
        await context.Database.EnsureCreatedAsync();
        context.SystemSettings.Add(new SystemSetting
        {
            Key = SystemSmsNotificationService.ApiTokenSettingKey,
            Value = "legacy-secret",
            CreatedAt = DateTime.UtcNow,
            UpdatedAt = DateTime.UtcNow,
        });
        await context.SaveChangesAsync();
        var keyDirectory = Directory.CreateTempSubdirectory("pp-sms-keys-");

        try
        {
            var dataProtectionProvider = DataProtectionProvider.Create(keyDirectory);
            await SmsCredentialProtectionBackfillService.EnsureProtectedAsync(
                context,
                dataProtectionProvider);
            var protectedValue = await context.SystemSettings
                .Where(item => item.Key == SystemSmsNotificationService.ApiTokenSettingKey)
                .Select(item => item.Value)
                .SingleAsync();

            Assert.StartsWith("dp:v1:", protectedValue, StringComparison.Ordinal);
            Assert.DoesNotContain("legacy-secret", protectedValue, StringComparison.Ordinal);

            await SmsCredentialProtectionBackfillService.EnsureProtectedAsync(
                context,
                dataProtectionProvider);
            Assert.Equal(
                protectedValue,
                await context.SystemSettings
                    .Where(item => item.Key == SystemSmsNotificationService.ApiTokenSettingKey)
                    .Select(item => item.Value)
                    .SingleAsync());
        }
        finally
        {
            keyDirectory.Delete(recursive: true);
        }
    }

    [Fact]
    public async Task SmsRu_SendUsesFormAndParsesProviderMessageId()
    {
        var handler = new RecordingHandler(_ => Json(
            """{"status":"OK","sms":{"79991112233":{"status_code":100,"sms_id":"sms-42"}}}"""));
        var provider = new SmsRuProvider(
            CreateClient(handler, "https://sms.ru/"),
            new FixedCredentialStore());

        var result = await provider.SendAsync(CreateRequest());

        Assert.True(result.Accepted);
        Assert.Equal("sms-42", result.ProviderMessageId);
        Assert.Equal(HttpMethod.Post, handler.RequestMethod);
        Assert.Equal("/sms/send", handler.RequestUri?.AbsolutePath);
        Assert.Contains("api_id=test-token", handler.RequestBody, StringComparison.Ordinal);
        Assert.Contains("to=79991112233", handler.RequestBody, StringComparison.Ordinal);
        Assert.DoesNotContain("test-token", handler.RequestUri?.Query ?? string.Empty, StringComparison.Ordinal);
    }

    [Fact]
    public async Task SmscRu_SendUsesApiKeyAndParsesNumericId()
    {
        var handler = new RecordingHandler(_ => Json("""{"id":715,"cnt":1}"""));
        var provider = new SmscRuProvider(
            CreateClient(handler, "https://smsc.ru/"),
            new FixedCredentialStore());

        var result = await provider.SendAsync(CreateRequest());

        Assert.True(result.Accepted);
        Assert.Equal("715", result.ProviderMessageId);
        Assert.Equal("/sys/send.php", handler.RequestUri?.AbsolutePath);
        Assert.Contains("apikey=test-token", handler.RequestBody, StringComparison.Ordinal);
        Assert.Contains("fmt=3", handler.RequestBody, StringComparison.Ordinal);
    }

    [Fact]
    public async Task SmsAero_SendUsesBasicAuthenticationAndParsesId()
    {
        var handler = new RecordingHandler(_ => Json("""{"success":true,"data":{"id":812}}"""));
        var provider = new SmsAeroProvider(
            CreateClient(handler, "https://gate.smsaero.ru/"),
            new FixedCredentialStore());

        var result = await provider.SendAsync(CreateRequest(account: "owner@example.com"));

        Assert.True(result.Accepted);
        Assert.Equal("812", result.ProviderMessageId);
        Assert.Equal("/v2/sms/send", handler.RequestUri?.AbsolutePath);
        Assert.Equal("Basic", handler.Authorization?.Scheme);
        Assert.Equal(
            Convert.ToBase64String(Encoding.UTF8.GetBytes("owner@example.com:test-token")),
            handler.Authorization?.Parameter);
    }

    [Fact]
    public async Task SmsRu_StatusUsesOfficialNumericCode()
    {
        var handler = new RecordingHandler(_ => Json(
            """{"status":"OK","sms":{"sms-42":{"status":"OK","status_code":103}}}"""));
        ISmsProvider provider = new SmsRuProvider(
            CreateClient(handler, "https://sms.ru/"),
            new FixedCredentialStore());

        var result = await provider.GetMessageStatusAsync(
            new SmsProviderMessageStatusRequest("sms-42", "+79991112233"));

        Assert.Equal(SmsProviderMessageStatuses.Delivered, result.Status);
        Assert.Equal("103", result.RawProviderStatus);
    }

    [Theory]
    [InlineData("[]")]
    [InlineData("null")]
    [InlineData("{")]
    [InlineData("""{"status":"ERROR","sms":{"sms-42":{"status_code":103}}}""")]
    [InlineData("""{"status":"OK","sms":{"another-message":{"status_code":103}}}""")]
    [InlineData("""{"status":"OK","sms":{"sms-42":{"status_code":[]}}}""")]
    public async Task SmsRu_StatusTreatsUnusableResponsesAsUnknown(string response)
    {
        var handler = new RecordingHandler(_ => Json(response));
        using var client = CreateClient(handler, "https://sms.ru/");
        ISmsProvider provider = new SmsRuProvider(client, new FixedCredentialStore());

        var result = await provider.GetMessageStatusAsync(
            new SmsProviderMessageStatusRequest("sms-42", "+79991112233"));

        Assert.Equal("sms-42", result.ProviderMessageId);
        Assert.Equal(SmsProviderMessageStatuses.Unknown, result.Status);
        Assert.Null(result.RawProviderStatus);
        Assert.Equal("sms-ru-status-unavailable", result.ErrorCode);
        Assert.Equal(1, handler.CallCount);
    }

    [Theory]
    [InlineData(1, SmsProviderMessageStatuses.Delivered)]
    [InlineData(3, SmsProviderMessageStatuses.Expired)]
    [InlineData(20, SmsProviderMessageStatuses.Failed)]
    public async Task SmscRu_StatusUsesRecipientAndMapsOfficialCode(int rawStatus, string expectedStatus)
    {
        var handler = new RecordingHandler(_ => Json($$"""{"status":{{rawStatus}},"id":715}"""));
        ISmsProvider provider = new SmscRuProvider(
            CreateClient(handler, "https://smsc.ru/"),
            new FixedCredentialStore());

        var result = await provider.GetMessageStatusAsync(
            new SmsProviderMessageStatusRequest("715", "+79991112233"));

        Assert.Equal(expectedStatus, result.Status);
        Assert.Equal("/sys/status.php", handler.RequestUri?.AbsolutePath);
        Assert.Contains("phone=79991112233", handler.RequestBody, StringComparison.Ordinal);
        Assert.Contains("id=715", handler.RequestBody, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData(SmscRuProvider.ProviderKey, """{"id":42,"status":1}""", true)]
    [InlineData(SmscRuProvider.ProviderKey, """{"id":"42","status":1}""", true)]
    [InlineData(SmscRuProvider.ProviderKey, """{"status":1}""", true)]
    [InlineData(SmscRuProvider.ProviderKey, """{"id":43,"status":1}""", false)]
    [InlineData(SmscRuProvider.ProviderKey, """{"id":null,"status":1}""", false)]
    [InlineData(SmscRuProvider.ProviderKey, """[{"id":42,"status":1}]""", false)]
    [InlineData(SmsAeroProvider.ProviderKey, """{"data":{"id":42,"status":"delivered"}}""", true)]
    [InlineData(SmsAeroProvider.ProviderKey, """{"data":{"id":"42","status":"delivered"}}""", true)]
    [InlineData(SmsAeroProvider.ProviderKey, """{"data":{"status":"delivered"}}""", true)]
    [InlineData(SmsAeroProvider.ProviderKey, """{"data":{"id":43,"status":"delivered"}}""", false)]
    [InlineData(SmsAeroProvider.ProviderKey, """{"data":{"id":null,"status":"delivered"}}""", false)]
    [InlineData(SmsAeroProvider.ProviderKey, """{"data":{"id":42,"status":1}}""", false)]
    public async Task ProviderStatus_UsesOnlyTheRequestedMessage(string providerKey, string response, bool delivered)
    {
        var handler = new RecordingHandler(_ => Json(response));
        using var client = CreateClient(handler, "https://sms.example.test/");
        var credentials = new FixedCredentialStore();
        ISmsProvider provider = providerKey == SmscRuProvider.ProviderKey
            ? new SmscRuProvider(client, credentials)
            : new SmsAeroProvider(client, credentials);

        var result = await provider.GetMessageStatusAsync(new SmsProviderMessageStatusRequest("42", "+79991112233"));

        Assert.Equal("42", result.ProviderMessageId);
        Assert.Equal(delivered ? SmsProviderMessageStatuses.Delivered : SmsProviderMessageStatuses.Unknown, result.Status);
        Assert.Equal(delivered, result.RawProviderStatus is not null);
        Assert.Equal(1, handler.CallCount);
    }

    [Theory]
    [InlineData("123")]
    [InlineData("+1 555 000-00-00")]
    [InlineData("")]
    public async Task Providers_RejectInvalidRussianPhoneBeforeNetwork(string phone)
    {
        var handler = new RecordingHandler(_ => Json("""{"status":"OK"}"""));
        var provider = new SmsRuProvider(
            CreateClient(handler, "https://sms.ru/"),
            new FixedCredentialStore());

        await Assert.ThrowsAsync<ArgumentException>(() => provider.SendAsync(CreateRequest(phone)));

        Assert.Equal(0, handler.CallCount);
    }

    [Theory]
    [InlineData(HttpStatusCode.TooManyRequests, SmsProviderMessageStatuses.Accepted, 2)]
    [InlineData(HttpStatusCode.PaymentRequired, SmsProviderMessageStatuses.Rejected, 1)]
    [InlineData(HttpStatusCode.ServiceUnavailable, SmsProviderMessageStatuses.Unknown, 1)]
    public async Task SmsRu_SendRetriesOnlyAnExplicitTransientRejection(
        HttpStatusCode initialStatus, string expectedStatus, int expectedCalls)
    {
        var responseStatus = initialStatus;
        var handler = new RecordingHandler(_ =>
        {
            if (responseStatus == HttpStatusCode.OK)
            {
                return Json("""{"status":"OK","sms":{"79991112233":{"status_code":100,"sms_id":"sms-42"}}}""");
            }

            var response = new HttpResponseMessage(responseStatus);
            responseStatus = HttpStatusCode.OK;
            return response;
        });
        using var httpClient = CreateClient(handler, "https://sms.example.test/");
        var provider = new SmsRuProvider(httpClient, new FixedCredentialStore());
        var executor = new SmsProviderResilienceExecutor(provider, SmsProviderResilienceOptions.Default with
        {
            RetryDelay = TimeSpan.Zero,
            MaxRetryDelay = TimeSpan.Zero,
        });

        var result = await executor.SendAsync(CreateRequest());

        Assert.Equal(expectedStatus, result.Status);
        Assert.Equal(expectedCalls, handler.CallCount);
    }

    [Theory]
    [InlineData(SmsRuProvider.ProviderKey, """{"status":"OK"}""")]
    [InlineData(SmscRuProvider.ProviderKey, "[]")]
    [InlineData(SmsAeroProvider.ProviderKey, "{")]
    [InlineData(SmsRuProvider.ProviderKey, """{"status":"OK","sms":{"79991112233":{"status_code":100}}}""")]
    [InlineData(SmsRuProvider.ProviderKey, """{"status":"OK","sms":{"79991112233":{"status_code":100,"sms_id":"id\u0007bad"}}}""")]
    [InlineData(SmscRuProvider.ProviderKey, """{"id":" "}""")]
    [InlineData(SmscRuProvider.ProviderKey, """{"id":"id\u0007bad"}""")]
    [InlineData(SmsAeroProvider.ProviderKey, """{"success":true}""")]
    [InlineData(SmsAeroProvider.ProviderKey, """{"success":true,"data":{"id":"id\u0007bad"}}""")]
    [InlineData(SmsAeroProvider.ProviderKey, """{"success":true,"data":{"id":"\uDEAD"}}""")]
    public async Task Providers_KeepIncompleteSendReceiptsUnknown(string providerKey, string body)
    {
        var handler = new RecordingHandler(_ => Json(body));
        using var httpClient = CreateClient(handler, "https://sms.example.test/");
        var credentials = new FixedCredentialStore();
        ISmsProvider provider = providerKey switch
        {
            SmsRuProvider.ProviderKey => new SmsRuProvider(httpClient, credentials),
            SmscRuProvider.ProviderKey => new SmscRuProvider(httpClient, credentials),
            SmsAeroProvider.ProviderKey => new SmsAeroProvider(httpClient, credentials),
            _ => throw new ArgumentOutOfRangeException(nameof(providerKey)),
        };

        var result = await new SmsProviderResilienceExecutor(provider).SendAsync(CreateRequest(account: "owner@example.test"));

        Assert.False(result.Accepted);
        Assert.Null(result.ProviderMessageId);
        Assert.Equal(SmsProviderMessageStatuses.Unknown, result.Status);
        Assert.Equal(1, handler.CallCount);
    }

    [Fact]
    public async Task SmsRu_InsufficientBalanceExplainsFailureWithoutRetrying()
    {
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        var options = new DbContextOptionsBuilder<PaymentContext>().UseSqlite(connection).Options;
        await using var context = new PaymentContext(options, useObjectAuditModel: false);
        await context.Database.EnsureCreatedAsync();
        var handler = new RecordingHandler(_ => new HttpResponseMessage(HttpStatusCode.PaymentRequired));
        using var client = CreateClient(handler, "https://sms.example.test/");
        var provider = new SmsRuProvider(client, new FixedCredentialStore());
        var service = new SystemSmsNotificationService(context, providers: [provider]);
        await service.UpdateSettingsAsync(new()
        {
            Enabled = true,
            ProviderKey = SmsRuProvider.ProviderKey,
            SenderName = "PayPlanner",
            ApiToken = "test-token",
        });

        var result = await service.SendMessageAsync("+79991112233", "Тестовое сообщение", "sms-balance");

        Assert.False(result.Success);
        Assert.Equal(NotificationDeliveryStatus.Failed, result.Status);
        Assert.Equal(SmsProviderMessageStatuses.Rejected, result.ProviderStatus);
        Assert.Equal("Недостаточно средств на балансе SMS-провайдера.", result.Error);
        Assert.Null(result.ProviderMessageId);
        Assert.Equal(1, handler.CallCount);
    }

    private static SmsProviderSendRequest CreateRequest(
        string phone = "+7 (999) 111-22-33",
        string account = "")
        => new(
            phone,
            "Тестовое сообщение",
            "PayPlanner",
            "pp-sms-v1-test",
            account,
            "test-token");

    private static HttpClient CreateClient(HttpMessageHandler handler, string baseAddress)
        => new(handler)
        {
            BaseAddress = new Uri(baseAddress),
        };

    private static HttpResponseMessage Json(string body)
        => new(HttpStatusCode.OK)
        {
            Content = new StringContent(body, Encoding.UTF8, "application/json"),
        };

    private sealed class FixedCredentialStore : ISmsProviderCredentialStore
    {
        public Task<SmsProviderCredentials> LoadAsync(
            string providerKey,
            CancellationToken cancellationToken = default)
            => Task.FromResult(new SmsProviderCredentials(
                providerKey,
                "owner@example.com",
                "PayPlanner",
                "test-token"));
    }

    private sealed class RecordingHandler(
        Func<HttpRequestMessage, HttpResponseMessage> responseFactory) : HttpMessageHandler
    {
        public int CallCount { get; private set; }
        public HttpMethod? RequestMethod { get; private set; }
        public Uri? RequestUri { get; private set; }
        public AuthenticationHeaderValue? Authorization { get; private set; }
        public string RequestBody { get; private set; } = string.Empty;

        protected override async Task<HttpResponseMessage> SendAsync(
            HttpRequestMessage request,
            CancellationToken cancellationToken)
        {
            CallCount++;
            RequestMethod = request.Method;
            RequestUri = request.RequestUri;
            Authorization = request.Headers.Authorization;
            RequestBody = request.Content is null
                ? string.Empty
                : await request.Content.ReadAsStringAsync(cancellationToken);
            return responseFactory(request);
        }
    }
}
