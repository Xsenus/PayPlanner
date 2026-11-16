using System.Net.Http.Headers;
using System.Net;
using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;

namespace PayPlanner.Api.Services;

public interface IYandexDiskService
{
    Task<YandexDiskCapacity> GetCapacityAsync(string id, CancellationToken cancellationToken = default)
        => throw new NotSupportedException();
    Task<YandexDiskConnectionsOverviewDto> GetConnectionsOverviewAsync(CancellationToken cancellationToken = default)
        => throw new NotSupportedException();
    string GetOAuthCallbackUrl(HttpRequest httpRequest)
        => $"{httpRequest.Scheme}://{httpRequest.Host}{httpRequest.PathBase}/api/yandex-disk/auth/callback";
    Task<YandexDiskConnectionDto> UpsertConnectionAsync(UpsertYandexDiskConnectionRequest request, CancellationToken cancellationToken = default)
        => throw new NotSupportedException();
    Task<YandexDiskStartAuthResponseDto> StartOAuthAsync(int userId, StartYandexDiskAuthRequest request, HttpRequest httpRequest, CancellationToken cancellationToken = default)
        => throw new NotSupportedException();
    Task<YandexDiskAuthStatusDto> GetOAuthStatusAsync(int userId, string state, CancellationToken cancellationToken = default)
        => throw new NotSupportedException();
    Task<string> HandleOAuthCallbackAsync(string? state, string? code, string? error, string? errorDescription, HttpRequest httpRequest, CancellationToken cancellationToken = default)
        => throw new NotSupportedException();
    Task DeleteConnectionAsync(string id, CancellationToken cancellationToken = default)
        => throw new NotSupportedException();
    Task<YandexDiskConnectionTestDto> TestConnectionAsync(string id, TestYandexDiskConnectionRequest request, CancellationToken cancellationToken = default)
        => throw new NotSupportedException();
    Task<YandexDiskListResponseDto> ListAsync(string id, string? path, int limit, int offset, CancellationToken cancellationToken = default)
        => throw new NotSupportedException();
    Task<YandexDiskOperationResultDto> CreateFolderAsync(string id, string? path, CancellationToken cancellationToken = default)
        => throw new NotSupportedException();
    Task<YandexDiskOperationResultDto> CopyAsync(string id, string? fromPath, string? toPath, bool overwrite, CancellationToken cancellationToken = default)
        => throw new NotSupportedException();
    Task<YandexDiskOperationResultDto> MoveAsync(string id, string? fromPath, string? toPath, bool overwrite, CancellationToken cancellationToken = default)
        => throw new NotSupportedException();
    Task<YandexDiskOperationResultDto> DeleteAsync(string id, string? path, bool permanently, CancellationToken cancellationToken = default)
        => throw new NotSupportedException();
    Task<YandexDiskOperationResultDto> UploadAsync(string id, string? path, Stream content, string? contentType, bool overwrite, CancellationToken cancellationToken = default)
        => throw new NotSupportedException();
    Task<YandexDiskDownload> DownloadAsync(string id, string? path, CancellationToken cancellationToken = default)
        => throw new NotSupportedException();
    async Task<YandexDiskStreamDownload> OpenReadAsync(string id, string? path, CancellationToken cancellationToken = default)
    {
        var download = await DownloadAsync(id, path, cancellationToken);
        var stream = new MemoryStream(download.Content, writable: false);
        return new YandexDiskStreamDownload(download.FileName, download.ContentType, stream, stream.Length, stream);
    }
    Task<YandexDiskTextFileDto> GetTextFileAsync(string id, string? path, CancellationToken cancellationToken = default)
        => throw new NotSupportedException();
    Task<YandexDiskOperationResultDto> SaveTextFileAsync(string id, UpdateYandexDiskTextFileRequest request, CancellationToken cancellationToken = default)
        => throw new NotSupportedException();
    Task<YandexDiskSettingsDto> GetSettingsAsync(CancellationToken cancellationToken = default);
    Task<YandexDiskSettingsDto> UpdateSettingsAsync(UpdateYandexDiskSettingsRequest request, CancellationToken cancellationToken = default);
    Task<YandexDiskConnectionTestDto> TestConnectionAsync(TestYandexDiskConnectionRequest request, CancellationToken cancellationToken = default);
    Task<YandexDiskListResponseDto> ListAsync(string? path, int limit, int offset, CancellationToken cancellationToken = default);
    Task<YandexDiskOperationResultDto> CreateFolderAsync(string? path, CancellationToken cancellationToken = default);
    Task<YandexDiskOperationResultDto> CopyAsync(string? fromPath, string? toPath, bool overwrite, CancellationToken cancellationToken = default);
    Task<YandexDiskOperationResultDto> MoveAsync(string? fromPath, string? toPath, bool overwrite, CancellationToken cancellationToken = default);
    Task<YandexDiskOperationResultDto> DeleteAsync(string? path, bool permanently, CancellationToken cancellationToken = default);
    Task<YandexDiskOperationResultDto> UploadAsync(string? path, Stream content, string? contentType, bool overwrite, CancellationToken cancellationToken = default);
    Task<YandexDiskDownload> DownloadAsync(string? path, CancellationToken cancellationToken = default);
    async Task<YandexDiskStreamDownload> OpenReadAsync(string? path, CancellationToken cancellationToken = default)
    {
        var download = await DownloadAsync(path, cancellationToken);
        var stream = new MemoryStream(download.Content, writable: false);
        return new YandexDiskStreamDownload(download.FileName, download.ContentType, stream, stream.Length, stream);
    }
    Task<YandexDiskTextFileDto> GetTextFileAsync(string? path, CancellationToken cancellationToken = default);
    Task<YandexDiskOperationResultDto> SaveTextFileAsync(UpdateYandexDiskTextFileRequest request, CancellationToken cancellationToken = default);
    Task<YandexDiskCrmSyncSettingsDto> GetCrmSyncSettingsAsync(CancellationToken cancellationToken = default);
    Task<YandexDiskCrmSyncSettingsDto> UpdateCrmSyncSettingsAsync(UpdateYandexDiskCrmSyncSettingsRequest request, CancellationToken cancellationToken = default);
    Task<YandexDiskCrmSyncPreviewDto> PreviewCrmSyncAsync(CancellationToken cancellationToken = default);
    Task<YandexDiskOperationResultDto> UploadCrmDocumentAsync(YandexDiskCrmDocumentUpload upload, CancellationToken cancellationToken = default);
    Task<YandexDiskFolderIdentity> GetExistingFolderIdentityAsync(string connectionId, string path, CancellationToken ct)
        => throw new NotSupportedException();
    Task<YandexDiskListResponseDto> ListExistingFoldersPageAsync(string connectionId, string path, int offset, CancellationToken ct)
        => throw new NotSupportedException();
    Task<YandexDiskBoundFolderListing> ListBoundFolderAsync(string connectionId, YandexDiskFolderIdentity folder, string relative, int offset,
        CancellationToken ct, string? folderVersion = null)
        => throw new NotSupportedException();
    Task<YandexDiskBoundFileDownload> OpenBoundFileAsync(string connectionId, YandexDiskFolderIdentity folder, string relative, CancellationToken ct,
        string? folderVersion = null)
        => throw new NotSupportedException();
    Task<YandexDiskBoundFileDownload> OpenMatchingBoundFileAsync(string connectionId, YandexDiskFolderIdentity folder,
        string relative, Stream original, CancellationToken ct, string? folderVersion = null)
        => throw new NotSupportedException();
    Task<YandexDiskOperationResultDto> UploadToExistingFolderAsync(string connectionId, YandexDiskFolderIdentity folder,
        string fileName, Stream content, string? contentType, CancellationToken ct, string? folderVersion = null)
        => throw new NotSupportedException();
    Task<BoundDiskFileVerification> VerifyBoundFileAsync(string connectionId, YandexDiskFolderIdentity folder,
        string fileName, Stream content, CancellationToken ct, string? folderVersion = null)
        => throw new NotSupportedException();
}

public enum BoundDiskFileVerification { Unconfirmed, Match, Different }

public sealed record YandexDiskFolderIdentity(string ResourceId, string FullPath);

public sealed record YandexDiskBoundFolderListing(YandexDiskListResponseDto Page, string? FolderVersion);

public sealed record YandexDiskBoundFileDownload(
    YandexDiskStreamDownload File,
    Func<CancellationToken, Task> ConfirmFolderAsync) : IAsyncDisposable
{
    public ValueTask DisposeAsync() => File.DisposeAsync();
}

public sealed record YandexDiskDownload(string FileName, string ContentType, byte[] Content);

public sealed record YandexDiskCapacity(string AccountUid, long TotalBytes, long UsedBytes);

public sealed record YandexDiskStreamDownload(
    string FileName,
    string ContentType,
    Stream Content,
    long SizeBytes,
    IAsyncDisposable Owner) : IAsyncDisposable
{
    public ValueTask DisposeAsync() => Owner.DisposeAsync();
}

public sealed record YandexDiskCrmDocumentUpload(
    Stream Content,
    string? ContentType,
    string OriginalFileName,
    string DocumentKind,
    string DocumentType,
    string? DocumentNumber,
    DateTime? DocumentDate,
    string DocumentTitle,
    string? ClientName,
    string? LegalEntityName,
    string? CaseNumber,
    string? CaseTitle,
    bool? OverwriteExisting = null);

public sealed class YandexDiskOperationException : Exception
{
    public YandexDiskOperationException(int statusCode, string message)
        : base(message)
    {
        StatusCode = statusCode;
    }

    public int StatusCode { get; }
    // Only a transfer that has reached the blob PUT can have committed bytes
    // without a reliable acknowledgement. REST/link failures remain unavailable.
    public bool OutcomeUnknown { get; init; }
    public bool FolderSelectionChanged { get; init; }
    public bool FileContentChanged { get; init; }
}

public sealed class YandexDiskService : IYandexDiskService
{
    private const string OAuthTokenSettingKey = "integrations.yandexDisk.oauthToken";
    private const string RootPathSettingKey = "integrations.yandexDisk.rootPath";
    private const string ConnectionsSettingKey = "integrations.yandexDisk.connections";
    private const string OAuthRequestsSettingKey = "integrations.yandexDisk.oauthRequests";
    private const string YandexEnabledKey = "auth.yandex.enabled";
    private const string YandexClientIdKey = "auth.yandex.clientId";
    private const string YandexClientSecretKey = "auth.yandex.clientSecret";
    private const string CrmSyncSettingsKey = "integrations.yandexDisk.crmSync.settings";
    private const string DefaultRootPath = "disk:/PayPlanner";
    private const string DefaultConnectionId = "default";
    private const string DefaultConnectionName = "Яндекс.Диск";
    private const string DefaultConnectionTestFolderPath = "_payplanner-test";
    private const string DefaultFolderTemplate = "CRM/{clientName}/{caseNumber}/{documentType}";
    private const string DefaultFileNameTemplate = "{documentDate}-{documentNumber}-{documentTitle}";
    private const string ConflictModeCrmMaster = "crmMaster";
    private const string ConflictModeYandexDiskMaster = "yandexDiskMaster";
    private const string ConflictModeManualConfirmation = "manualConfirmation";
    private const string ApiBaseUrl = "https://cloud-api.yandex.net/v1/disk";
    private const string YandexAuthEndpoint = "https://oauth.yandex.ru/authorize";
    private const string YandexTokenEndpoint = "https://oauth.yandex.ru/token";
    private const string YandexDiskScopes = "cloud_api:disk.read cloud_api:disk.write";
    private const string ProtectedTokenPrefix = "protected:v1:";
    private const int OAuthPollIntervalMs = 2000;
    private const int MaxTextFileBytes = 2 * 1024 * 1024;
    private static readonly TimeSpan OAuthRequestLifetime = TimeSpan.FromMinutes(15);
    private static readonly IDataProtectionProvider FallbackDataProtectionProvider = new EphemeralDataProtectionProvider();
    private static readonly SemaphoreSlim OAuthRequestLock = new(1, 1);
    private static readonly string[] CrmSyncTemplateTokens =
    [
        "clientName",
        "legalEntityName",
        "caseNumber",
        "caseTitle",
        "documentType",
        "documentNumber",
        "documentDate",
        "documentTitle"
    ];
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);

    private readonly PaymentContext _db;
    private readonly HttpClient _httpClient;
    private readonly IConfiguration _configuration;
    private readonly IDataProtector _tokenProtector;

    public YandexDiskService(PaymentContext db, HttpClient httpClient)
        : this(db, httpClient, new ConfigurationBuilder().Build(), FallbackDataProtectionProvider)
    {
    }

    [ActivatorUtilitiesConstructor]
    public YandexDiskService(
        PaymentContext db,
        HttpClient httpClient,
        IConfiguration configuration,
        IDataProtectionProvider dataProtectionProvider)
    {
        _db = db;
        _httpClient = httpClient;
        _configuration = configuration;
        _tokenProtector = dataProtectionProvider.CreateProtector("PayPlanner.YandexDisk.Tokens.v1");
    }

    public async Task<YandexDiskCapacity> GetCapacityAsync(string id, CancellationToken cancellationToken = default)
    {
        var settings = await LoadConfiguredConnectionAsync(id, cancellationToken);
        using var payload = await SendJsonAsync<JsonDocument>(HttpMethod.Get,
            $"{ApiBaseUrl}?fields=total_space,used_space,user.uid", settings.OAuthToken!, null, cancellationToken);
        var root = payload.RootElement;
        // Missing values must never deserialize into a plausible zero-byte quota.
        if (root.ValueKind != JsonValueKind.Object
            || !root.TryGetProperty("total_space", out var totalValue) || totalValue.ValueKind != JsonValueKind.Number
            || !totalValue.TryGetInt64(out var total) || total < 0
            || !root.TryGetProperty("used_space", out var usedValue) || usedValue.ValueKind != JsonValueKind.Number
            || !usedValue.TryGetInt64(out var used) || used < 0
            || !root.TryGetProperty("user", out var user) || user.ValueKind != JsonValueKind.Object
            || !user.TryGetProperty("uid", out var uidValue) || uidValue.ValueKind != JsonValueKind.String
            || uidValue.GetString() is not { Length: > 0 and <= 128 } uid
            || uid.Any(c => c is < '0' or > '9'))
            throw new YandexDiskOperationException(502, "Яндекс.Диск не подтвердил квоту и владельца диска.");
        return new(uid, total, used);
    }

    public async Task<YandexDiskSettingsDto> GetSettingsAsync(CancellationToken cancellationToken = default)
    {
        var settings = await LoadSettingsAsync(cancellationToken);
        return BuildSettingsDto(settings);
    }

    public async Task<YandexDiskConnectionsOverviewDto> GetConnectionsOverviewAsync(CancellationToken cancellationToken = default)
    {
        var connections = await LoadConnectionsAsync(cancellationToken);
        return new YandexDiskConnectionsOverviewDto
        {
            Connections = connections.Select(BuildConnectionDto).ToList(),
        };
    }

    public string GetOAuthCallbackUrl(HttpRequest httpRequest)
        => BuildAbsoluteUrl(httpRequest, "/api/yandex-disk/auth/callback");

    public async Task<YandexDiskConnectionDto> UpsertConnectionAsync(
        UpsertYandexDiskConnectionRequest request,
        CancellationToken cancellationToken = default)
    {
        var now = DateTime.UtcNow;
        var connections = await LoadConnectionsAsync(cancellationToken);
        var id = string.IsNullOrWhiteSpace(request.Id) ? Guid.NewGuid().ToString("N") : NormalizeConnectionId(request.Id);
        var existing = connections.FirstOrDefault(item => string.Equals(item.Id, id, StringComparison.OrdinalIgnoreCase));

        if (existing is null && !string.IsNullOrWhiteSpace(request.Id))
        {
            throw new YandexDiskOperationException(404, "Подключение Я.Диска не найдено.");
        }

        var token = existing?.OAuthToken;
        var tokenUnavailable = existing?.TokenUnavailable == true;
        if (request.ClearToken)
        {
            token = null;
            tokenUnavailable = false;
        }
        else if (!string.IsNullOrWhiteSpace(request.OAuthToken))
        {
            token = request.OAuthToken.Trim();
            tokenUnavailable = false;
        }

        if (existing is null && string.IsNullOrWhiteSpace(token))
        {
            throw new YandexDiskOperationException(400, "Укажите OAuth-токен Я.Диска.");
        }

        var updated = new YandexDiskConnectionState(
            id,
            NormalizeConnectionName(request.Name, existing?.Name, connections.Count),
            token,
            NormalizeRootPath(request.RootPath ?? existing?.RootPath),
            request.IsEnabled,
            now)
        {
            TokenUnavailable = tokenUnavailable,
        };

        if (existing is null)
        {
            connections.Add(updated);
        }
        else
        {
            var index = connections.FindIndex(item => string.Equals(item.Id, id, StringComparison.OrdinalIgnoreCase));
            connections[index] = updated;
        }

        await SaveConnectionsAsync(connections, cancellationToken);
        return BuildConnectionDto(updated);
    }

    public async Task<YandexDiskStartAuthResponseDto> StartOAuthAsync(
        int userId,
        StartYandexDiskAuthRequest request,
        HttpRequest httpRequest,
        CancellationToken cancellationToken = default)
    {
        var oauthSettings = await ResolveOAuthSettingsAsync(cancellationToken);
        if (!oauthSettings.Ready)
        {
            throw new YandexDiskOperationException(400, "OAuth Яндекса не настроен. Заполните Client ID и Client Secret в настройках внешней авторизации.");
        }

        var connections = await LoadConnectionsAsync(cancellationToken);
        var existingId = string.IsNullOrWhiteSpace(request.ConnectionId) ? null : NormalizeConnectionId(request.ConnectionId);
        var existing = existingId is null
            ? null
            : connections.FirstOrDefault(item => string.Equals(item.Id, existingId, StringComparison.OrdinalIgnoreCase));
        if (existingId is not null && existing is null)
        {
            throw new YandexDiskOperationException(404, "Подключение Я.Диска не найдено.");
        }

        var connectionId = existing?.Id ?? Guid.NewGuid().ToString("N");
        var state = GenerateToken(32);
        var now = DateTime.UtcNow;
        var authRequest = new YandexDiskOAuthRequestState(
            state,
            userId,
            connectionId,
            NormalizeConnectionName(request.Name, existing?.Name, connections.Count),
            NormalizeRootPath(request.RootPath ?? existing?.RootPath),
            request.IsEnabled,
            NormalizeReturnUrl(request.ReturnUrl),
            "pending",
            null,
            now,
            now.Add(OAuthRequestLifetime),
            null);

        await OAuthRequestLock.WaitAsync(cancellationToken);
        try
        {
            var requests = await LoadOAuthRequestsAsync(cancellationToken);
            requests.RemoveAll(item => item.ExpiresAt < now.AddHours(-1));
            requests.Add(authRequest);
            await SaveOAuthRequestsAsync(requests, cancellationToken);
        }
        finally
        {
            OAuthRequestLock.Release();
        }

        var callbackUrl = BuildAbsoluteUrl(httpRequest, "/api/yandex-disk/auth/callback");
        var query = new Dictionary<string, string?>
        {
            ["response_type"] = "code",
            ["client_id"] = oauthSettings.ClientId,
            ["redirect_uri"] = callbackUrl,
            ["state"] = state,
            ["scope"] = YandexDiskScopes,
            ["force_confirm"] = "yes",
            ["device_id"] = $"pp-yd-{connectionId}",
            ["device_name"] = "PayPlanner CRM — общий Яндекс.Диск",
        };

        return new YandexDiskStartAuthResponseDto
        {
            State = state,
            AuthUrl = QueryHelpers.AddQueryString(YandexAuthEndpoint, query),
            PollIntervalMs = OAuthPollIntervalMs,
        };
    }

    public async Task<YandexDiskAuthStatusDto> GetOAuthStatusAsync(
        int userId,
        string state,
        CancellationToken cancellationToken = default)
    {
        var requests = await LoadOAuthRequestsAsync(cancellationToken);
        var authRequest = requests.FirstOrDefault(item => item.UserId == userId && string.Equals(item.State, state, StringComparison.Ordinal))
            ?? throw new YandexDiskOperationException(404, "Запрос подключения Я.Диска не найден.");
        var status = authRequest.Status == "pending" && authRequest.ExpiresAt <= DateTime.UtcNow
            ? "expired"
            : authRequest.Status;

        return new YandexDiskAuthStatusDto
        {
            State = authRequest.State,
            Status = status,
            Completed = status is "completed" or "failed" or "expired",
            Detail = authRequest.Error,
            ConnectionId = status == "completed" ? authRequest.ConnectionId : null,
            ReturnUrl = authRequest.ReturnUrl,
        };
    }

    public async Task<string> HandleOAuthCallbackAsync(
        string? state,
        string? code,
        string? error,
        string? errorDescription,
        HttpRequest httpRequest,
        CancellationToken cancellationToken = default)
    {
        var normalizedState = state?.Trim();
        if (string.IsNullOrWhiteSpace(normalizedState))
        {
            return BuildOAuthPopupHtml(false, "Яндекс не вернул идентификатор запроса.");
        }

        YandexDiskOAuthRequestState? authRequest;
        var claimed = false;
        await OAuthRequestLock.WaitAsync(cancellationToken);
        try
        {
            var requests = await LoadOAuthRequestsAsync(cancellationToken);
            var requestIndex = requests.FindIndex(item => string.Equals(item.State, normalizedState, StringComparison.Ordinal));
            authRequest = requestIndex >= 0 ? requests[requestIndex] : null;
            if (authRequest?.Status == "pending")
            {
                authRequest = authRequest with { Status = "processing" };
                requests[requestIndex] = authRequest;
                await SaveOAuthRequestsAsync(requests, cancellationToken);
                claimed = true;
            }
        }
        finally
        {
            OAuthRequestLock.Release();
        }

        if (authRequest is null)
        {
            return BuildOAuthPopupHtml(false, "Запрос подключения Я.Диска не найден.");
        }

        if (!claimed && authRequest.Status == "completed")
        {
            return BuildOAuthPopupHtml(true, "Яндекс.Диск уже подключён. Можно вернуться в CRM.", authRequest.ReturnUrl);
        }

        if (!claimed && authRequest.Status is "failed" or "expired")
        {
            return BuildOAuthPopupHtml(false, authRequest.Error ?? "Подключение Яндекс.Диска не завершено.", authRequest.ReturnUrl);
        }

        if (!claimed)
        {
            return BuildOAuthPopupHtml(false, "Запрос подключения Яндекс.Диска уже обрабатывается.", authRequest.ReturnUrl);
        }

        if (authRequest.ExpiresAt <= DateTime.UtcNow)
        {
            await UpdateOAuthRequestAsync(authRequest with { Status = "expired", Error = "Срок действия подключения истёк. Запустите его заново.", CompletedAt = DateTime.UtcNow }, cancellationToken);
            return BuildOAuthPopupHtml(false, "Срок действия подключения истёк. Запустите его заново.", authRequest.ReturnUrl);
        }

        if (!string.IsNullOrWhiteSpace(error))
        {
            var rawDetail = string.IsNullOrWhiteSpace(errorDescription) ? error.Trim() : errorDescription.Trim();
            var detail = rawDetail.Length <= 2000 ? rawDetail : rawDetail[..2000];
            await UpdateOAuthRequestAsync(authRequest with { Status = "failed", Error = detail, CompletedAt = DateTime.UtcNow }, cancellationToken);
            return BuildOAuthPopupHtml(false, detail, authRequest.ReturnUrl);
        }

        if (string.IsNullOrWhiteSpace(code))
        {
            const string detail = "Яндекс не вернул код авторизации.";
            await UpdateOAuthRequestAsync(authRequest with { Status = "failed", Error = detail, CompletedAt = DateTime.UtcNow }, cancellationToken);
            return BuildOAuthPopupHtml(false, detail, authRequest.ReturnUrl);
        }

        try
        {
            var oauthSettings = await ResolveOAuthSettingsAsync(cancellationToken);
            if (!oauthSettings.Ready)
            {
                throw new YandexDiskOperationException(400, "OAuth Яндекса больше не настроен.");
            }

            var callbackUrl = BuildAbsoluteUrl(httpRequest, "/api/yandex-disk/auth/callback");
            var accessToken = await ExchangeOAuthCodeAsync(oauthSettings, code.Trim(), callbackUrl, cancellationToken);
            await ValidateOAuthTokenAsync(accessToken, cancellationToken);
            await SaveOAuthConnectionAsync(authRequest, accessToken, cancellationToken);
            await UpdateOAuthRequestAsync(authRequest with { Status = "completed", Error = null, CompletedAt = DateTime.UtcNow }, cancellationToken);
            return BuildOAuthPopupHtml(true, "Яндекс.Диск подключён. Можно вернуться в CRM.", authRequest.ReturnUrl);
        }
        catch (Exception ex) when (ex is YandexDiskOperationException or HttpRequestException or JsonException)
        {
            var detail = ex.Message;
            await UpdateOAuthRequestAsync(authRequest with { Status = "failed", Error = detail, CompletedAt = DateTime.UtcNow }, cancellationToken);
            return BuildOAuthPopupHtml(false, detail, authRequest.ReturnUrl);
        }
    }

    public async Task DeleteConnectionAsync(string id, CancellationToken cancellationToken = default)
    {
        var normalizedId = NormalizeConnectionId(id);
        var connections = await LoadConnectionsAsync(cancellationToken);
        var removed = connections.RemoveAll(item => string.Equals(item.Id, normalizedId, StringComparison.OrdinalIgnoreCase));
        if (removed == 0)
        {
            throw new YandexDiskOperationException(404, "Подключение Я.Диска не найдено.");
        }

        await SaveConnectionsAsync(connections, cancellationToken);
    }

    public async Task<YandexDiskSettingsDto> UpdateSettingsAsync(UpdateYandexDiskSettingsRequest request, CancellationToken cancellationToken = default)
    {
        var connections = await LoadConnectionsAsync(cancellationToken);
        var defaultConnection = ResolveDefaultConnection(connections);
        await UpsertConnectionAsync(new UpsertYandexDiskConnectionRequest
        {
            Id = defaultConnection?.Id,
            Name = defaultConnection?.Name ?? DefaultConnectionName,
            OAuthToken = request.OAuthToken,
            ClearToken = request.ClearToken,
            RootPath = request.RootPath ?? defaultConnection?.RootPath,
            IsEnabled = defaultConnection?.IsEnabled ?? true,
        }, cancellationToken);
        return await GetSettingsAsync(cancellationToken);
    }

    public async Task<YandexDiskConnectionTestDto> TestConnectionAsync(
        string id,
        TestYandexDiskConnectionRequest request,
        CancellationToken cancellationToken = default)
    {
        var settings = await LoadConfiguredConnectionAsync(id, cancellationToken);
        return await TestConnectionAsync(settings, request, cancellationToken);
    }

    public async Task<YandexDiskConnectionTestDto> TestConnectionAsync(
        TestYandexDiskConnectionRequest request,
        CancellationToken cancellationToken = default)
    {
        var settings = await LoadConfiguredSettingsAsync(cancellationToken);
        return await TestConnectionAsync(settings, request, cancellationToken);
    }

    private async Task<YandexDiskConnectionTestDto> TestConnectionAsync(
        YandexDiskSettingsState settings,
        TestYandexDiskConnectionRequest request,
        CancellationToken cancellationToken)
    {
        var token = settings.OAuthToken!;
        var checkedAt = DateTime.UtcNow;
        var testFolderPath = NormalizeConnectionTestFolderPath(request.TestFolderPath);
        var marker = $"payplanner-connection-test-{checkedAt:yyyyMMddHHmmss}.txt";
        var testFilePath = $"{testFolderPath}/{marker}";
        var steps = new List<YandexDiskConnectionTestStepDto>();

        await SendJsonAsync<YandexDiskResourcePayload>(
            HttpMethod.Get,
            $"{ApiBaseUrl}/resources?path={Uri.EscapeDataString(settings.RootPath)}&limit=1&offset=0",
            token,
            null,
            cancellationToken);
        steps.Add(BuildConnectionTestStep("root", "Проверка корневой папки", "Корневая папка доступна."));

        try
        {
            await SendAndDiscardAsync(
                HttpMethod.Put,
                $"{ApiBaseUrl}/resources?path={Uri.EscapeDataString(BuildFullPath(settings.RootPath, testFolderPath))}",
                token,
                null,
                cancellationToken);
            steps.Add(BuildConnectionTestStep("folder", "Проверка тестовой папки", "Тестовая папка создана."));
        }
        catch (YandexDiskOperationException ex) when (ex.StatusCode == StatusCodes.Status409Conflict)
        {
            steps.Add(BuildConnectionTestStep("folder", "Проверка тестовой папки", "Тестовая папка уже существует и доступна."));
        }

        var markerText = $"PayPlanner Yandex Disk connection test {checkedAt:O}";
        var testFileFullPath = BuildFullPath(settings.RootPath, testFilePath);
        var uploadLink = await SendJsonAsync<YandexDiskLinkPayload>(
            HttpMethod.Get,
            $"{ApiBaseUrl}/resources/upload?path={Uri.EscapeDataString(testFileFullPath)}&overwrite=true",
            token,
            null,
            cancellationToken);

        using (var content = new StringContent(markerText, Encoding.UTF8, "text/plain"))
        using (var uploadResponse = await _httpClient.PutAsync(uploadLink.Href, content, cancellationToken))
        {
            await EnsureSuccessAsync(uploadResponse, cancellationToken);
        }

        steps.Add(BuildConnectionTestStep("upload", "Проверка загрузки файла", "Служебный файл загружен в тестовую папку."));

        Exception? primaryError = null;
        try
        {
            var downloadLink = await SendJsonAsync<YandexDiskLinkPayload>(
                HttpMethod.Get,
                $"{ApiBaseUrl}/resources/download?path={Uri.EscapeDataString(testFileFullPath)}",
                token,
                null,
                cancellationToken);

            using (var downloadResponse = await _httpClient.GetAsync(downloadLink.Href, cancellationToken))
            {
                await EnsureSuccessAsync(downloadResponse, cancellationToken);
                var downloaded = await downloadResponse.Content.ReadAsStringAsync(cancellationToken);
                if (!string.Equals(downloaded, markerText, StringComparison.Ordinal))
                {
                    throw new YandexDiskOperationException(502, "Яндекс.Диск вернул служебный файл с неожиданным содержимым. Повторите проверку позже.");
                }
            }

            steps.Add(BuildConnectionTestStep("download", "Проверка скачивания файла", "Служебный файл скачан и прочитан."));
        }
        catch (Exception ex)
        {
            primaryError = ex;
            throw;
        }
        finally
        {
            try
            {
                await SendAndDiscardAsync(
                    HttpMethod.Delete,
                    $"{ApiBaseUrl}/resources?path={Uri.EscapeDataString(testFileFullPath)}&permanently=true",
                    token,
                    null,
                    cancellationToken);
                steps.Add(BuildConnectionTestStep("cleanup", "Очистка служебного файла", "Служебный файл удален после проверки."));
            }
            catch when (primaryError is not null)
            {
                // Preserve the original connection-test failure; cleanup was already a best-effort recovery step.
            }
        }

        return new YandexDiskConnectionTestDto
        {
            Success = true,
            RootPath = settings.RootPath,
            TestFolderPath = $"/{testFolderPath}",
            TestFilePath = $"/{testFilePath}",
            CheckedAt = checkedAt,
            Steps = steps,
        };
    }

    public async Task<YandexDiskListResponseDto> ListAsync(string? path, int limit, int offset, CancellationToken cancellationToken = default)
    {
        var settings = await LoadConfiguredSettingsAsync(cancellationToken);
        return await ListAsync(settings, path, limit, offset, cancellationToken);
    }

    public async Task<YandexDiskListResponseDto> ListAsync(
        string id,
        string? path,
        int limit,
        int offset,
        CancellationToken cancellationToken = default)
    {
        var settings = await LoadConfiguredConnectionAsync(id, cancellationToken);
        return await ListAsync(settings, path, limit, offset, cancellationToken);
    }

    private async Task<YandexDiskListResponseDto> ListAsync(
        YandexDiskSettingsState settings,
        string? path,
        int limit,
        int offset,
        CancellationToken cancellationToken,
        bool createMissingRoot = true)
    {
        var normalizedLimit = Math.Clamp(limit <= 0 ? 100 : limit, 1, 500);
        var normalizedOffset = Math.Max(offset, 0);
        var fullPath = BuildFullPath(settings.RootPath, NormalizeRelativePath(path));
        var token = settings.OAuthToken!;
        YandexDiskResourcePayload resource;
        try
        {
            resource = await SendJsonAsync<YandexDiskResourcePayload>(
                HttpMethod.Get,
                $"{ApiBaseUrl}/resources?path={Uri.EscapeDataString(fullPath)}&limit={normalizedLimit}&offset={normalizedOffset}",
                token,
                null,
                cancellationToken);
        }
        catch (YandexDiskOperationException ex) when (createMissingRoot && ex.StatusCode == StatusCodes.Status404NotFound && string.IsNullOrWhiteSpace(NormalizeRelativePath(path)))
        {
            await EnsureRootPathAsync(settings, cancellationToken);
            resource = await SendJsonAsync<YandexDiskResourcePayload>(
                HttpMethod.Get,
                $"{ApiBaseUrl}/resources?path={Uri.EscapeDataString(fullPath)}&limit={normalizedLimit}&offset={normalizedOffset}",
                token,
                null,
                cancellationToken);
        }

        return new YandexDiskListResponseDto
        {
            Current = MapResource(resource, settings.RootPath),
            Items = resource.Embedded?.Items?.Select(item => MapResource(item, settings.RootPath)).ToList() ?? [],
            Limit = resource.Embedded?.Limit ?? normalizedLimit,
            Offset = resource.Embedded?.Offset ?? normalizedOffset,
            Total = resource.Embedded?.Total ?? 0,
        };
    }

    public async Task<YandexDiskOperationResultDto> CreateFolderAsync(string? path, CancellationToken cancellationToken = default)
    {
        var settings = await LoadConfiguredSettingsAsync(cancellationToken);
        return await CreateFolderAsync(settings, path, cancellationToken);
    }

    public async Task<YandexDiskOperationResultDto> CreateFolderAsync(string id, string? path, CancellationToken cancellationToken = default)
    {
        var settings = await LoadConfiguredConnectionAsync(id, cancellationToken);
        return await CreateFolderAsync(settings, path, cancellationToken);
    }

    private async Task<YandexDiskOperationResultDto> CreateFolderAsync(
        YandexDiskSettingsState settings,
        string? path,
        CancellationToken cancellationToken)
    {
        var relativePath = NormalizeRequiredRelativePath(path, "Укажите путь новой папки.");
        var fullPath = BuildFullPath(settings.RootPath, relativePath);
        var token = settings.OAuthToken!;
        await SendAndDiscardAsync(
            HttpMethod.Put,
            $"{ApiBaseUrl}/resources?path={Uri.EscapeDataString(fullPath)}",
            token,
            null,
            cancellationToken);

        return BuildResult(relativePath);
    }

    public Task<YandexDiskOperationResultDto> CopyAsync(string? fromPath, string? toPath, bool overwrite, CancellationToken cancellationToken = default)
        => CopyOrMoveAsync("copy", null, fromPath, toPath, overwrite, cancellationToken);

    public Task<YandexDiskOperationResultDto> CopyAsync(string id, string? fromPath, string? toPath, bool overwrite, CancellationToken cancellationToken = default)
        => CopyOrMoveAsync("copy", id, fromPath, toPath, overwrite, cancellationToken);

    public Task<YandexDiskOperationResultDto> MoveAsync(string? fromPath, string? toPath, bool overwrite, CancellationToken cancellationToken = default)
        => CopyOrMoveAsync("move", null, fromPath, toPath, overwrite, cancellationToken);

    public Task<YandexDiskOperationResultDto> MoveAsync(string id, string? fromPath, string? toPath, bool overwrite, CancellationToken cancellationToken = default)
        => CopyOrMoveAsync("move", id, fromPath, toPath, overwrite, cancellationToken);

    public async Task<YandexDiskOperationResultDto> DeleteAsync(string? path, bool permanently, CancellationToken cancellationToken = default)
    {
        var settings = await LoadConfiguredSettingsAsync(cancellationToken);
        return await DeleteAsync(settings, path, permanently, cancellationToken);
    }

    public async Task<YandexDiskOperationResultDto> DeleteAsync(string id, string? path, bool permanently, CancellationToken cancellationToken = default)
    {
        var settings = await LoadConfiguredConnectionAsync(id, cancellationToken);
        return await DeleteAsync(settings, path, permanently, cancellationToken);
    }

    private async Task<YandexDiskOperationResultDto> DeleteAsync(
        YandexDiskSettingsState settings,
        string? path,
        bool permanently,
        CancellationToken cancellationToken)
    {
        var relativePath = NormalizeRequiredRelativePath(path, "Выберите файл или папку для удаления.");
        var fullPath = BuildFullPath(settings.RootPath, relativePath);
        var token = settings.OAuthToken!;
        await SendAndDiscardAsync(
            HttpMethod.Delete,
            $"{ApiBaseUrl}/resources?path={Uri.EscapeDataString(fullPath)}&permanently={permanently.ToString().ToLowerInvariant()}",
            token,
            null,
            cancellationToken);

        return BuildResult(relativePath);
    }

    public async Task<YandexDiskOperationResultDto> UploadAsync(
        string? path,
        Stream content,
        string? contentType,
        bool overwrite,
        CancellationToken cancellationToken = default)
    {
        var settings = await LoadConfiguredSettingsAsync(cancellationToken);
        return await UploadAsync(settings, path, content, contentType, overwrite, cancellationToken);
    }

    public async Task<YandexDiskOperationResultDto> UploadAsync(
        string id,
        string? path,
        Stream content,
        string? contentType,
        bool overwrite,
        CancellationToken cancellationToken = default)
    {
        var settings = await LoadConfiguredConnectionAsync(id, cancellationToken);
        return await UploadAsync(settings, path, content, contentType, overwrite, cancellationToken);
    }

    private async Task<YandexDiskOperationResultDto> UploadAsync(
        YandexDiskSettingsState settings,
        string? path,
        Stream content,
        string? contentType,
        bool overwrite,
        CancellationToken cancellationToken,
        bool createParents = true,
        Func<CancellationToken, Task>? validateDestination = null)
    {
        var relativePath = NormalizeRequiredRelativePath(path, "Укажите путь файла для загрузки.");
        var separatorIndex = relativePath.LastIndexOf('/');
        var parentPath = separatorIndex > 0 ? relativePath[..separatorIndex] : string.Empty;
        if (createParents)
            await EnsureFolderPathAsync(settings, parentPath, cancellationToken);
        var fullPath = BuildFullPath(settings.RootPath, relativePath);
        var token = settings.OAuthToken!;
        var link = await SendJsonAsync<YandexDiskLinkPayload>(
            HttpMethod.Get,
            $"{ApiBaseUrl}/resources/upload?path={Uri.EscapeDataString(fullPath)}&overwrite={overwrite.ToString().ToLowerInvariant()}",
            token,
            null,
            cancellationToken);

        if (validateDestination is not null)
            await validateDestination(cancellationToken);

        using var streamContent = new StreamContent(new BorrowedReadStream(content));
        if (!string.IsNullOrWhiteSpace(contentType))
        {
            streamContent.Headers.ContentType = MediaTypeHeaderValue.Parse(contentType);
        }

        try
        {
            using var uploadResponse = await _httpClient.PutAsync(link.Href, streamContent, cancellationToken);
            await EnsureSuccessAsync(uploadResponse, cancellationToken);
        }
        catch (HttpRequestException)
        {
            throw new YandexDiskOperationException(502, "Ответ на загрузку Яндекс.Диска не получен. Файл мог сохраниться; перед повторной загрузкой нужно проверить его.") { OutcomeUnknown = true };
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            throw new YandexDiskOperationException(504, "Время ожидания ответа на загрузку Яндекс.Диска истекло. Файл мог сохраниться; перед повторной загрузкой нужно проверить его.") { OutcomeUnknown = true };
        }
        catch (YandexDiskOperationException ex) when (ex.StatusCode is 408 or 425 or 429 or >= 500)
        {
            throw new YandexDiskOperationException(ex.StatusCode, ex.Message) { OutcomeUnknown = true };
        }
        return BuildResult(relativePath);
    }

    public async Task<YandexDiskFolderIdentity> GetExistingFolderIdentityAsync(string connectionId, string path, CancellationToken ct)
    {
        var settings = await LoadConfiguredConnectionAsync(connectionId, ct);
        return await ReadFolderIdentityAsync(settings, path, ct);
    }

    public async Task<YandexDiskListResponseDto> ListExistingFoldersPageAsync(string connectionId, string path, int offset, CancellationToken ct)
    {
        var settings = await LoadConfiguredConnectionAsync(connectionId, ct);
        var listing = await ListAsync(settings, path, 100, offset, ct, createMissingRoot: false);
        var expectedPath = BuildFullPath(settings.RootPath, NormalizeRelativePath(path));
        if (!string.Equals(listing.Current.FullPath, expectedPath, StringComparison.Ordinal))
            throw new YandexDiskOperationException(StatusCodes.Status404NotFound, "Папка недоступна.");
        return listing;
    }

    public async Task<YandexDiskBoundFolderListing> ListBoundFolderAsync(string connectionId, YandexDiskFolderIdentity folder,
        string relative, int offset, CancellationToken ct, string? folderVersion = null)
    {
        var settings = await LoadConfiguredConnectionAsync(connectionId, ct);
        var target = await ResolveBoundReadPathAsync(settings, folder, relative, ct);
        var (version, validateFolder) = await CaptureBoundFolderCheckAsync(settings, folder, target, ct, folderVersion);
        var listing = await ListAsync(settings, target, 100, offset, ct, createMissingRoot: false);
        await validateFolder(ct);
        if (listing.Current.Type != "dir" || listing.Current.FullPath != BuildFullPath(settings.RootPath, target))
            throw new YandexDiskOperationException(409, "Яндекс.Диск не подтвердил выбранную папку.");
        return new(listing, version);
    }

    public async Task<YandexDiskBoundFileDownload> OpenBoundFileAsync(string connectionId, YandexDiskFolderIdentity folder,
        string relative, CancellationToken ct, string? folderVersion = null)
    {
        var settings = await LoadConfiguredConnectionAsync(connectionId, ct);
        var filePath = NormalizeRequiredRelativePath(relative, "Выберите файл для скачивания.");
        var target = await ResolveBoundReadPathAsync(settings, folder, filePath, ct);
        var (_, validateFolder) = await CaptureBoundFolderCheckAsync(settings, folder, target[..target.LastIndexOf('/')], ct, folderVersion);
        var download = await OpenReadAsync(settings, target, ct, validateFolder);
        try
        {
            await validateFolder(ct);
            return new(download, validateFolder);
        }
        catch
        {
            await download.DisposeAsync();
            throw;
        }
    }

    public async Task<YandexDiskOperationResultDto> UploadToExistingFolderAsync(string connectionId, YandexDiskFolderIdentity folder,
        string fileName, Stream content, string? contentType, CancellationToken ct, string? folderVersion = null)
    {
        var settings = await LoadConfiguredConnectionAsync(connectionId, ct);
        var (target, validateDestination) = await PrepareBoundFileDestinationAsync(settings, folder, fileName, ct, folderVersion);
        var start = content.CanSeek ? content.Position : (long?)null;
        YandexDiskOperationResultDto result;
        try
        {
            result = await UploadAsync(settings, target, content, contentType,
                overwrite: false, ct, createParents: false, validateDestination: validateDestination);
        }
        catch (YandexDiskOperationException ex) when (start.HasValue && (ex.StatusCode == 409 || ex.OutcomeUnknown))
        {
            content.Position = start.Value;
            if (await CompareBoundFileAsync(settings, target, content, validateDestination, ct) == BoundDiskFileVerification.Match)
                return BuildResult(target);
            throw;
        }

        try
        {
            await validateDestination(ct);
        }
        catch (Exception ex) when (IsBoundDestinationCheckFailure(ex, ct))
        {
            throw new YandexDiskOperationException(502,
                "Яндекс.Диск принял файл, но папка назначения не подтверждена. Проверьте содержимое папки перед повтором.")
            { OutcomeUnknown = true };
        }
        return result;
    }

    public async Task<BoundDiskFileVerification> VerifyBoundFileAsync(string connectionId, YandexDiskFolderIdentity folder, string fileName,
        Stream content, CancellationToken ct, string? folderVersion = null)
    {
        var settings = await LoadConfiguredConnectionAsync(connectionId, ct);
        var (target, validateDestination) = await PrepareBoundFileDestinationAsync(settings, folder, fileName, ct, folderVersion);
        return await CompareBoundFileAsync(settings, target, content, validateDestination, ct);
    }

    private async Task<(string Path, Func<CancellationToken, Task> Validate)> PrepareBoundFileDestinationAsync(
        YandexDiskSettingsState settings, YandexDiskFolderIdentity folder, string fileName, CancellationToken ct, string? folderVersion)
    {
        var target = await ResolveBoundPathAsync(settings, folder, fileName, ct);
        var parent = target[..target.LastIndexOf('/')];
        var (_, validate) = await CaptureBoundFolderCheckAsync(settings, folder, parent, ct, folderVersion);
        return (target, validate);
    }

    private static string GetBoundSubfolderVersion(YandexDiskFolderIdentity folder, YandexDiskFolderIdentity subfolder)
        => Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(new { folder, subfolder })));

    private async Task<(string? Version, Func<CancellationToken, Task> Validate)> CaptureBoundFolderCheckAsync(
        YandexDiskSettingsState settings, YandexDiskFolderIdentity folder, string path, CancellationToken ct,
        string? expectedFolderVersion = null)
    {
        YandexDiskFolderIdentity? subfolder;
        try
        {
            subfolder = BuildFullPath(settings.RootPath, path) == folder.FullPath
                ? null : await ReadFolderIdentityAsync(settings, path, ct);
        }
        catch (YandexDiskOperationException ex) when (expectedFolderVersion is not null && ex.StatusCode is 404 or 409)
        {
            throw BoundFolderSelectionChanged();
        }

        var version = subfolder is null ? null : GetBoundSubfolderVersion(folder, subfolder);
        if (expectedFolderVersion is not null && !string.Equals(expectedFolderVersion, version, StringComparison.Ordinal))
            throw BoundFolderSelectionChanged();

        return (version, async token =>
        {
            await ResolveBoundReadPathAsync(settings, folder, "", token);
            if (subfolder is not null && await ReadFolderIdentityAsync(settings, path, token) != subfolder)
                throw BoundFolderSelectionChanged();
        });
    }

    private static YandexDiskOperationException BoundFolderSelectionChanged()
        => new(409, "Подпапка дела изменилась. Выберите папку заново.") { FolderSelectionChanged = true };

    private async Task<BoundDiskFileVerification> CompareBoundFileAsync(YandexDiskSettingsState settings, string target, Stream content,
        Func<CancellationToken, Task> validateDestination, CancellationToken ct)
    {
        using var comparison = CancellationTokenSource.CreateLinkedTokenSource(ct);
        comparison.CancelAfter(_httpClient.Timeout);
        var token = comparison.Token;
        try
        {
            await validateDestination(token);
            await using var existing = await OpenReadAsync(settings, target, token);
            var sameContent = await HasSameContentsAsync(content, existing, token);
            await validateDestination(token);
            return sameContent ? BoundDiskFileVerification.Match : BoundDiskFileVerification.Different;
        }
        catch (Exception ex) when (IsBoundDestinationCheckFailure(ex, ct))
        {
            ct.ThrowIfCancellationRequested();
            return BoundDiskFileVerification.Unconfirmed;
        }
    }

    private static async Task<bool> HasSameContentsAsync(Stream content, YandexDiskStreamDownload existing, CancellationToken ct,
        Stream? verifiedBytes = null)
    {
        if (content.CanSeek && existing.SizeBytes != content.Length - content.Position) return false;
        var expected = new byte[64 * 1024];
        var actual = new byte[expected.Length];
        long compared = 0;
        while (true)
        {
            var count = await content.ReadAtLeastAsync(expected, expected.Length, false, ct);
            if (count == 0) break;
            if (count > existing.SizeBytes - compared) return false;

            await existing.Content.ReadExactlyAsync(actual.AsMemory(0, count), ct);
            if (!expected.AsSpan(0, count).SequenceEqual(actual.AsSpan(0, count))) return false;
            if (verifiedBytes is not null) await verifiedBytes.WriteAsync(actual.AsMemory(0, count), ct);
            compared += count;
        }

        return compared == existing.SizeBytes && await existing.Content.ReadAsync(actual.AsMemory(0, 1), ct) == 0;
    }

    public async Task<YandexDiskBoundFileDownload> OpenMatchingBoundFileAsync(string connectionId, YandexDiskFolderIdentity folder,
        string relative, Stream original, CancellationToken ct, string? folderVersion = null)
    {
        using var transfer = CancellationTokenSource.CreateLinkedTokenSource(ct);
        transfer.CancelAfter(_httpClient.Timeout);
        var token = transfer.Token;
        try
        {
            // Hand off exactly the bytes compared, even if the provider replaces the file before the response starts.
            FileStream? spool = null;
            try
            {
                YandexDiskBoundFileDownload download;
                await using (var remote = await OpenBoundFileAsync(connectionId, folder, relative, token, folderVersion))
                {
                    spool = CreateVerifiedDiskDownloadSpool();
                    if (!await HasSameContentsAsync(original, remote.File, token, spool))
                        throw new YandexDiskOperationException(409, "Файл на Диске отличается от исходного документа.") { FileContentChanged = true };

                    spool.Position = 0;
                    download = new(new(remote.File.FileName, remote.File.ContentType, spool, spool.Length, spool), remote.ConfirmFolderAsync);
                }
                spool = null;
                return download;
            }
            finally
            {
                if (spool is not null) await spool.DisposeAsync();
            }
        }
        catch (Exception ex) when (ex is not YandexDiskOperationException && IsBoundDestinationCheckFailure(ex, ct))
        {
            ct.ThrowIfCancellationRequested();
            throw new YandexDiskOperationException(502, "Не удалось подтвердить содержимое копии на Яндекс.Диске.");
        }
    }

    private static FileStream CreateVerifiedDiskDownloadSpool()
    {
        var options = new FileStreamOptions
        {
            Mode = FileMode.CreateNew,
            Access = FileAccess.ReadWrite,
            Share = FileShare.None,
            Options = FileOptions.Asynchronous | FileOptions.SequentialScan | FileOptions.DeleteOnClose,
        };
        if (!OperatingSystem.IsWindows()) options.UnixCreateMode = UnixFileMode.UserRead | UnixFileMode.UserWrite;
        return new FileStream(Path.Combine(Path.GetTempPath(), $"pp_verified_disk_copy_{Guid.NewGuid():N}.tmp"), options);
    }

    private static bool IsBoundDestinationCheckFailure(Exception error, CancellationToken ct)
        => error is YandexDiskOperationException or IOException or HttpRequestException or JsonException
            || error is OperationCanceledException && !ct.IsCancellationRequested;

    private async Task<string> ResolveBoundReadPathAsync(YandexDiskSettingsState settings, YandexDiskFolderIdentity folder,
        string relative, CancellationToken ct)
    {
        try { return await ResolveBoundPathAsync(settings, folder, relative, ct); }
        catch (YandexDiskOperationException error) when (error.StatusCode is 400 or 404 or 409)
        {
            throw new YandexDiskOperationException(StatusCodes.Status412PreconditionFailed,
                "Папка дела изменилась. Проверьте привязку.");
        }
    }

    private async Task<string> ResolveBoundPathAsync(YandexDiskSettingsState settings, YandexDiskFolderIdentity folder,
        string relative, CancellationToken ct)
    {
        var root = settings.RootPath.TrimEnd('/') + "/";
        if (!folder.FullPath.StartsWith(root, StringComparison.Ordinal))
            throw new YandexDiskOperationException(409, "Корень подключения изменился. Проверьте привязку дела.");
        var path = folder.FullPath[root.Length..];
        if (await ReadFolderIdentityAsync(settings, path, ct) != folder)
            throw new YandexDiskOperationException(409, "Папка дела изменилась. Проверьте привязку.");
        var suffix = NormalizeRelativePath(relative);
        return suffix.Length == 0 ? path : $"{path}/{suffix}";
    }

    private async Task<YandexDiskFolderIdentity> ReadFolderIdentityAsync(YandexDiskSettingsState settings, string path, CancellationToken ct)
    {
        var relative = NormalizeRequiredRelativePath(path, "Выберите папку дела внутри корня подключения.");
        var fullPath = BuildFullPath(settings.RootPath, relative);
        var resource = await SendJsonAsync<YandexDiskResourcePayload>(HttpMethod.Get,
            $"{ApiBaseUrl}/resources?path={Uri.EscapeDataString(fullPath)}&fields=type,path,resource_id",
            settings.OAuthToken!, null, ct);
        if (resource.Type != "dir" || string.IsNullOrWhiteSpace(resource.ResourceId) || resource.Path != fullPath)
            throw new YandexDiskOperationException(400, "Яндекс.Диск не подтвердил существующую папку.");
        return new(resource.ResourceId, fullPath);
    }

    public async Task<YandexDiskDownload> DownloadAsync(string? path, CancellationToken cancellationToken = default)
    {
        var settings = await LoadConfiguredSettingsAsync(cancellationToken);
        return await DownloadAsync(settings, path, cancellationToken);
    }

    public async Task<YandexDiskDownload> DownloadAsync(string id, string? path, CancellationToken cancellationToken = default)
    {
        var settings = await LoadConfiguredConnectionAsync(id, cancellationToken);
        return await DownloadAsync(settings, path, cancellationToken);
    }

    private async Task<YandexDiskDownload> DownloadAsync(
        YandexDiskSettingsState settings,
        string? path,
        CancellationToken cancellationToken)
    {
        await using var streamed = await OpenReadAsync(settings, path, cancellationToken);
        using var buffer = new MemoryStream();
        await streamed.Content.CopyToAsync(buffer, cancellationToken);
        return new YandexDiskDownload(streamed.FileName, streamed.ContentType, buffer.ToArray());
    }

    public async Task<YandexDiskStreamDownload> OpenReadAsync(string? path, CancellationToken cancellationToken = default)
    {
        var settings = await LoadConfiguredSettingsAsync(cancellationToken);
        return await OpenReadAsync(settings, path, cancellationToken);
    }

    public async Task<YandexDiskStreamDownload> OpenReadAsync(string id, string? path, CancellationToken cancellationToken = default)
    {
        var settings = await LoadConfiguredConnectionAsync(id, cancellationToken);
        return await OpenReadAsync(settings, path, cancellationToken);
    }

    private async Task<YandexDiskStreamDownload> OpenReadAsync(
        YandexDiskSettingsState settings,
        string? path,
        CancellationToken cancellationToken,
        Func<CancellationToken, Task>? validateFolder = null)
    {
        var relativePath = NormalizeRequiredRelativePath(path, "Выберите файл для скачивания.");
        var fullPath = BuildFullPath(settings.RootPath, relativePath);
        var link = await SendJsonAsync<YandexDiskLinkPayload>(
            HttpMethod.Get,
            $"{ApiBaseUrl}/resources/download?path={Uri.EscapeDataString(fullPath)}",
            settings.OAuthToken!,
            null,
            cancellationToken);
        if (validateFolder is not null) await validateFolder(cancellationToken);
        var response = await _httpClient.GetAsync(link.Href, HttpCompletionOption.ResponseHeadersRead, cancellationToken);
        try
        {
            await EnsureSuccessAsync(response, cancellationToken);
            var size = response.Content.Headers.ContentLength;
            if (size is null)
            {
                // Chunked downloads do not declare a length. Do not turn an unknown
                // size into zero: use the existing authenticated resource metadata API.
                var resource = await SendJsonAsync<YandexDiskResourcePayload>(HttpMethod.Get,
                    $"{ApiBaseUrl}/resources?path={Uri.EscapeDataString(fullPath)}&fields=size,type", settings.OAuthToken!, null, cancellationToken);
                if (resource.Size is null or < 0 || resource.Type != "file")
                    throw new YandexDiskOperationException(502, "Яндекс.Диск не подтвердил размер скачиваемого файла.");
                size = resource.Size;
            }
            var stream = await response.Content.ReadAsStreamAsync(cancellationToken);
            var fileName = Path.GetFileName(relativePath.Replace('\\', '/'));
            var ownedContent = new Storage.OwnedProviderStream(stream, new DelegateAsyncDisposable(response.Dispose));
            return new YandexDiskStreamDownload(
                string.IsNullOrWhiteSpace(fileName) ? "yandex-disk-file" : fileName,
                response.Content.Headers.ContentType?.ToString() ?? "application/octet-stream",
                ownedContent,
                size.Value,
                ownedContent);
        }
        catch
        {
            response.Dispose();
            throw;
        }
    }

    public async Task<YandexDiskTextFileDto> GetTextFileAsync(string? path, CancellationToken cancellationToken = default)
    {
        var download = await DownloadAsync(path, cancellationToken);
        if (download.Content.Length > MaxTextFileBytes)
        {
            throw new YandexDiskOperationException(400, "Файл слишком большой для встроенного текстового редактора.");
        }

        return new YandexDiskTextFileDto
        {
            Path = NormalizeDisplayPath(path),
            Content = DecodeText(download.Content),
        };
    }

    public async Task<YandexDiskTextFileDto> GetTextFileAsync(string id, string? path, CancellationToken cancellationToken = default)
    {
        var download = await DownloadAsync(id, path, cancellationToken);
        if (download.Content.Length > MaxTextFileBytes)
        {
            throw new YandexDiskOperationException(400, "Файл слишком большой для встроенного текстового редактора.");
        }

        return new YandexDiskTextFileDto
        {
            Path = NormalizeDisplayPath(path),
            Content = DecodeText(download.Content),
        };
    }

    public async Task<YandexDiskOperationResultDto> SaveTextFileAsync(UpdateYandexDiskTextFileRequest request, CancellationToken cancellationToken = default)
    {
        var bytes = new UTF8Encoding(encoderShouldEmitUTF8Identifier: false).GetBytes(request.Content ?? string.Empty);
        await using var stream = new MemoryStream(bytes);
        return await UploadAsync(request.Path, stream, "text/plain; charset=utf-8", request.Overwrite, cancellationToken);
    }

    public async Task<YandexDiskOperationResultDto> SaveTextFileAsync(string id, UpdateYandexDiskTextFileRequest request, CancellationToken cancellationToken = default)
    {
        var bytes = new UTF8Encoding(encoderShouldEmitUTF8Identifier: false).GetBytes(request.Content ?? string.Empty);
        await using var stream = new MemoryStream(bytes);
        return await UploadAsync(id, request.Path, stream, "text/plain; charset=utf-8", request.Overwrite, cancellationToken);
    }

    public async Task<YandexDiskCrmSyncSettingsDto> GetCrmSyncSettingsAsync(CancellationToken cancellationToken = default)
    {
        var setting = await _db.SystemSettings
            .AsNoTracking()
            .FirstOrDefaultAsync(item => item.Key == CrmSyncSettingsKey, cancellationToken);

        if (setting is null || string.IsNullOrWhiteSpace(setting.Value))
        {
            return BuildDefaultCrmSyncSettings();
        }

        try
        {
            var stored = JsonSerializer.Deserialize<YandexDiskCrmSyncSettingsDto>(setting.Value, JsonOptions);
            if (stored is not null)
            {
                var normalized = NormalizeCrmSyncSettings(stored);
                normalized.UpdatedAt = setting.UpdatedAt;
                return normalized;
            }
        }
        catch (JsonException)
        {
            // Invalid JSON should not break the settings screen.
        }

        var defaults = BuildDefaultCrmSyncSettings();
        defaults.UpdatedAt = setting.UpdatedAt;
        return defaults;
    }

    public async Task<YandexDiskCrmSyncSettingsDto> UpdateCrmSyncSettingsAsync(
        UpdateYandexDiskCrmSyncSettingsRequest request,
        CancellationToken cancellationToken = default)
    {
        var now = DateTime.UtcNow;
        var normalized = NormalizeCrmSyncSettings(new YandexDiskCrmSyncSettingsDto
        {
            Enabled = request.Enabled,
            SyncInvoices = request.SyncInvoices,
            SyncActs = request.SyncActs,
            SyncContracts = request.SyncContracts,
            SyncCaseDocuments = request.SyncCaseDocuments,
            SyncTaskFiles = request.SyncTaskFiles,
            OverwriteExisting = request.OverwriteExisting,
            ConflictResolutionMode = request.ConflictResolutionMode ?? string.Empty,
            FolderTemplate = request.FolderTemplate ?? string.Empty,
            FileNameTemplate = request.FileNameTemplate ?? string.Empty,
            UpdatedAt = now,
        });
        normalized.UpdatedAt = now;

        await UpsertSettingAsync(CrmSyncSettingsKey, JsonSerializer.Serialize(normalized, JsonOptions), now, cancellationToken);
        await _db.SaveChangesAsync(cancellationToken);
        return normalized;
    }

    public async Task<YandexDiskOperationResultDto> UploadCrmDocumentAsync(
        YandexDiskCrmDocumentUpload upload,
        CancellationToken cancellationToken = default)
    {
        var syncSettings = await GetCrmSyncSettingsAsync(cancellationToken);
        if (!syncSettings.Enabled)
        {
            throw new YandexDiskOperationException(400, "Включите правила синхронизации CRM в разделе Я.Диск.");
        }

        if (!IsCrmDocumentKindEnabled(syncSettings, upload.DocumentKind))
        {
            throw new YandexDiskOperationException(400, "Для этого типа CRM-документа синхронизация с Яндекс.Диском отключена.");
        }

        var settings = await LoadConfiguredSettingsAsync(cancellationToken);
        var tokens = BuildCrmDocumentTokens(upload);
        var folderPath = ApplyCrmTemplate(syncSettings.FolderTemplate, tokens, isFileName: false);
        var fileName = ApplyCrmTemplate(syncSettings.FileNameTemplate, tokens, isFileName: true);
        fileName = EnsureFileExtension(fileName, upload.OriginalFileName);
        var targetPath = string.IsNullOrWhiteSpace(folderPath) ? fileName : $"{folderPath}/{fileName}";
        var overwrite = ResolveCrmOverwrite(upload.OverwriteExisting, syncSettings);

        try
        {
            return await UploadAsync(targetPath, upload.Content, upload.ContentType, overwrite, cancellationToken);
        }
        catch (YandexDiskOperationException ex) when (ex.StatusCode == 409 && !overwrite)
        {
            throw new YandexDiskOperationException(409, BuildCrmConflictMessage(syncSettings.ConflictResolutionMode));
        }
    }

    public async Task<YandexDiskCrmSyncPreviewDto> PreviewCrmSyncAsync(CancellationToken cancellationToken = default)
    {
        var syncSettings = await GetCrmSyncSettingsAsync(cancellationToken);
        var diskSettings = await LoadSettingsAsync(cancellationToken);
        var samples = BuildCrmPreviewSamples();

        return new YandexDiskCrmSyncPreviewDto
        {
            SyncEnabled = syncSettings.Enabled,
            OverwriteExisting = syncSettings.OverwriteExisting,
            ConflictResolutionMode = syncSettings.ConflictResolutionMode,
            ConflictResolutionModeText = syncSettings.ConflictResolutionModeText,
            RootPath = diskSettings.RootPath,
            FolderTemplate = syncSettings.FolderTemplate,
            FileNameTemplate = syncSettings.FileNameTemplate,
            Items = samples.Select(sample => BuildPreviewItem(syncSettings, diskSettings.RootPath, sample)).ToList(),
        };
    }

    private async Task<YandexDiskOperationResultDto> CopyOrMoveAsync(
        string operation,
        string? connectionId,
        string? fromPath,
        string? toPath,
        bool overwrite,
        CancellationToken cancellationToken)
    {
        var settings = string.IsNullOrWhiteSpace(connectionId)
            ? await LoadConfiguredSettingsAsync(cancellationToken)
            : await LoadConfiguredConnectionAsync(connectionId, cancellationToken);
        var fromRelative = NormalizeRequiredRelativePath(fromPath, "Выберите исходный файл или папку.");
        var toRelative = NormalizeRequiredRelativePath(toPath, "Укажите новый путь.");
        var fromFullPath = BuildFullPath(settings.RootPath, fromRelative);
        var toFullPath = BuildFullPath(settings.RootPath, toRelative);
        var token = settings.OAuthToken!;
        await SendAndDiscardAsync(
            HttpMethod.Post,
            $"{ApiBaseUrl}/resources/{operation}?from={Uri.EscapeDataString(fromFullPath)}&path={Uri.EscapeDataString(toFullPath)}&overwrite={overwrite.ToString().ToLowerInvariant()}",
            token,
            null,
            cancellationToken);

        return BuildResult(toRelative);
    }

    private async Task<YandexDiskSettingsState> LoadConfiguredSettingsAsync(CancellationToken cancellationToken)
    {
        var settings = await LoadSettingsAsync(cancellationToken);
        ThrowIfTokenUnavailable(settings);
        if (string.IsNullOrWhiteSpace(settings.OAuthToken))
        {
            throw new YandexDiskOperationException(400, "Сначала сохраните OAuth-токен Яндекс.Диска в настройках раздела.");
        }

        return settings;
    }

    private async Task<YandexDiskSettingsState> LoadConfiguredConnectionAsync(string id, CancellationToken cancellationToken)
    {
        var normalizedId = NormalizeConnectionId(id);
        var connections = await LoadConnectionsAsync(cancellationToken);
        var settings = connections.FirstOrDefault(item => string.Equals(item.Id, normalizedId, StringComparison.OrdinalIgnoreCase))
            ?? throw new YandexDiskOperationException(404, "Подключение Я.Диска не найдено.");

        if (!settings.IsEnabled)
        {
            throw new YandexDiskOperationException(400, "Подключение Я.Диска отключено.");
        }

        ThrowIfTokenUnavailable(settings);
        if (string.IsNullOrWhiteSpace(settings.OAuthToken))
        {
            throw new YandexDiskOperationException(400, "Сначала сохраните OAuth-токен Я.Диска в подключении.");
        }

        return settings;
    }

    private async Task<YandexDiskSettingsState> LoadSettingsAsync(CancellationToken cancellationToken)
    {
        var connections = await LoadConnectionsAsync(cancellationToken);
        return ResolveDefaultConnection(connections)
            ?? new YandexDiskConnectionState(DefaultConnectionId, DefaultConnectionName, null, DefaultRootPath, true, null);
    }

    private async Task<List<YandexDiskConnectionState>> LoadConnectionsAsync(CancellationToken cancellationToken)
    {
        var connectionSetting = await _db.SystemSettings
            .AsNoTracking()
            .FirstOrDefaultAsync(item => item.Key == ConnectionsSettingKey, cancellationToken);

        if (connectionSetting is not null && !string.IsNullOrWhiteSpace(connectionSetting.Value))
        {
            try
            {
                var stored = JsonSerializer.Deserialize<List<YandexDiskConnectionState>>(connectionSetting.Value, JsonOptions) ?? [];
                var normalized = stored
                    .Where(item => !string.IsNullOrWhiteSpace(item.Id))
                    .Select(NormalizeStoredConnection)
                    .ToList();
                if (!normalized.Any(item => item.TokenUnavailable)
                    && stored.Any(item => !string.IsNullOrWhiteSpace(item.OAuthToken)
                        && !item.OAuthToken.StartsWith(ProtectedTokenPrefix, StringComparison.Ordinal)))
                {
                    await SaveConnectionsAsync(normalized, cancellationToken);
                }

                return normalized;
            }
            catch (JsonException)
            {
                // Invalid JSON should not break the settings screen; fall back to legacy keys.
            }
        }

        var legacy = await LoadLegacySettingsAsync(cancellationToken);
        if (string.IsNullOrWhiteSpace(legacy.OAuthToken) && legacy.RootPath == DefaultRootPath)
        {
            return [];
        }

        var migrated = new List<YandexDiskConnectionState> { legacy };
        await SaveConnectionsAsync(migrated, cancellationToken);
        return migrated;
    }

    private async Task<YandexDiskConnectionState> LoadLegacySettingsAsync(CancellationToken cancellationToken)
    {
        var rows = await _db.SystemSettings
            .AsNoTracking()
            .Where(item => item.Key == OAuthTokenSettingKey || item.Key == RootPathSettingKey)
            .ToListAsync(cancellationToken);

        var tokenSetting = rows.FirstOrDefault(item => item.Key == OAuthTokenSettingKey);
        var rootSetting = rows.FirstOrDefault(item => item.Key == RootPathSettingKey);
        var (token, tokenUnavailable) = ReadStoredToken(tokenSetting?.Value?.Trim());
        return new YandexDiskConnectionState(
            DefaultConnectionId,
            DefaultConnectionName,
            token,
            NormalizeRootPath(rootSetting?.Value),
            true,
            new[] { tokenSetting?.UpdatedAt, rootSetting?.UpdatedAt }.Where(value => value.HasValue).Max())
        {
            TokenUnavailable = tokenUnavailable,
        };
    }

    private async Task SaveConnectionsAsync(List<YandexDiskConnectionState> connections, CancellationToken cancellationToken)
    {
        var now = DateTime.UtcNow;
        var normalized = connections
            .Select(item => item with
            {
                Id = NormalizeConnectionId(item.Id),
                Name = NormalizeConnectionName(item.Name, null, 0),
                RootPath = NormalizeRootPath(item.RootPath),
                UpdatedAt = item.UpdatedAt ?? now,
            })
            .ToList();

        var protectedConnections = normalized
            .Select(item => item with
            {
                OAuthToken = item.TokenUnavailable ? item.OAuthToken : ProtectToken(item.OAuthToken),
                TokenUnavailable = false,
            })
            .ToList();
        await UpsertSettingAsync(ConnectionsSettingKey, JsonSerializer.Serialize(protectedConnections, JsonOptions), now, cancellationToken);
        var defaultConnection = ResolveDefaultConnection(normalized);
        if (defaultConnection is null)
        {
            await RemoveSettingAsync(OAuthTokenSettingKey, cancellationToken);
            await RemoveSettingAsync(RootPathSettingKey, cancellationToken);
        }
        else
        {
            await UpsertSettingAsync(RootPathSettingKey, defaultConnection.RootPath, now, cancellationToken);
            if (string.IsNullOrWhiteSpace(defaultConnection.OAuthToken))
            {
                await RemoveSettingAsync(OAuthTokenSettingKey, cancellationToken);
            }
            else
            {
                var storedToken = defaultConnection.TokenUnavailable
                    ? defaultConnection.OAuthToken
                    : ProtectToken(defaultConnection.OAuthToken);
                await UpsertSettingAsync(OAuthTokenSettingKey, storedToken!, now, cancellationToken);
            }
        }

        await _db.SaveChangesAsync(cancellationToken);
    }

    private async Task<YandexOAuthSettings> ResolveOAuthSettingsAsync(CancellationToken cancellationToken)
    {
        var rows = await _db.SystemSettings
            .AsNoTracking()
            .Where(item => item.Key == YandexEnabledKey || item.Key == YandexClientIdKey || item.Key == YandexClientSecretKey)
            .ToDictionaryAsync(item => item.Key, item => item.Value, cancellationToken);
        var enabledRaw = GetSettingOrConfiguration(rows, YandexEnabledKey, "Auth:Yandex:Enabled");
        var enabled = enabledRaw?.Trim().ToLowerInvariant() is "1" or "true" or "yes" or "on";
        return new YandexOAuthSettings(
            enabled,
            GetSettingOrConfiguration(rows, YandexClientIdKey, "Auth:Yandex:ClientId"),
            GetSettingOrConfiguration(rows, YandexClientSecretKey, "Auth:Yandex:ClientSecret"));
    }

    private string? GetSettingOrConfiguration(IReadOnlyDictionary<string, string> values, string key, string configPath)
    {
        if (values.TryGetValue(key, out var stored) && !string.IsNullOrWhiteSpace(stored))
        {
            return stored.Trim();
        }

        var configured = _configuration[configPath];
        return string.IsNullOrWhiteSpace(configured) ? null : configured.Trim();
    }

    private async Task<string> ExchangeOAuthCodeAsync(
        YandexOAuthSettings settings,
        string code,
        string callbackUrl,
        CancellationToken cancellationToken)
    {
        using var response = await _httpClient.PostAsync(
            YandexTokenEndpoint,
            new FormUrlEncodedContent(new Dictionary<string, string>
            {
                ["grant_type"] = "authorization_code",
                ["code"] = code,
                ["client_id"] = settings.ClientId!,
                ["client_secret"] = settings.ClientSecret!,
                ["redirect_uri"] = callbackUrl,
            }),
            cancellationToken);
        var payload = await response.Content.ReadAsStringAsync(cancellationToken);
        if (!response.IsSuccessStatusCode)
        {
            throw new YandexDiskOperationException((int)response.StatusCode, ReadOAuthError(payload, response.ReasonPhrase));
        }

        using var document = JsonDocument.Parse(payload);
        if (!document.RootElement.TryGetProperty("access_token", out var tokenElement) || string.IsNullOrWhiteSpace(tokenElement.GetString()))
        {
            throw new YandexDiskOperationException(400, "Яндекс не вернул OAuth-токен для Диска.");
        }

        return tokenElement.GetString()!;
    }

    private async Task ValidateOAuthTokenAsync(string accessToken, CancellationToken cancellationToken)
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, $"{ApiBaseUrl}?fields=user.login,user.display_name");
        request.Headers.Authorization = new AuthenticationHeaderValue("OAuth", accessToken);
        using var response = await _httpClient.SendAsync(request, cancellationToken);
        if (response.IsSuccessStatusCode)
        {
            return;
        }

        var payload = await response.Content.ReadAsStringAsync(cancellationToken);
        throw new YandexDiskOperationException(
            (int)response.StatusCode,
            response.StatusCode is HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden
                ? "OAuth-приложению Яндекса не выданы права чтения и записи Яндекс.Диска. Добавьте их в настройках приложения и повторите подключение."
                : BuildYandexDiskErrorMessage(
                    (int)response.StatusCode,
                    string.IsNullOrWhiteSpace(payload) ? response.ReasonPhrase ?? string.Empty : payload));
    }

    private async Task SaveOAuthConnectionAsync(
        YandexDiskOAuthRequestState authRequest,
        string accessToken,
        CancellationToken cancellationToken)
    {
        var connections = await LoadConnectionsAsync(cancellationToken);
        var existingIndex = connections.FindIndex(item => string.Equals(item.Id, authRequest.ConnectionId, StringComparison.OrdinalIgnoreCase));
        var updated = new YandexDiskConnectionState(
            authRequest.ConnectionId,
            authRequest.Name,
            accessToken,
            authRequest.RootPath,
            authRequest.IsEnabled,
            DateTime.UtcNow);

        await EnsureRootPathAsync(updated, cancellationToken);
        if (existingIndex < 0)
        {
            connections.Add(updated);
        }
        else
        {
            connections[existingIndex] = updated;
        }

        await SaveConnectionsAsync(connections, cancellationToken);
    }

    private async Task<List<YandexDiskOAuthRequestState>> LoadOAuthRequestsAsync(CancellationToken cancellationToken)
    {
        var setting = await _db.SystemSettings
            .AsNoTracking()
            .FirstOrDefaultAsync(item => item.Key == OAuthRequestsSettingKey, cancellationToken);
        if (string.IsNullOrWhiteSpace(setting?.Value))
        {
            return [];
        }

        try
        {
            return JsonSerializer.Deserialize<List<YandexDiskOAuthRequestState>>(setting.Value, JsonOptions) ?? [];
        }
        catch (JsonException)
        {
            return [];
        }
    }

    private async Task SaveOAuthRequestsAsync(List<YandexDiskOAuthRequestState> requests, CancellationToken cancellationToken)
    {
        await UpsertSettingAsync(OAuthRequestsSettingKey, JsonSerializer.Serialize(requests, JsonOptions), DateTime.UtcNow, cancellationToken);
        await _db.SaveChangesAsync(cancellationToken);
    }

    private async Task UpdateOAuthRequestAsync(YandexDiskOAuthRequestState updated, CancellationToken cancellationToken)
    {
        await OAuthRequestLock.WaitAsync(cancellationToken);
        try
        {
            var requests = await LoadOAuthRequestsAsync(cancellationToken);
            var index = requests.FindIndex(item => string.Equals(item.State, updated.State, StringComparison.Ordinal));
            if (index >= 0)
            {
                requests[index] = updated;
                await SaveOAuthRequestsAsync(requests, cancellationToken);
            }
        }
        finally
        {
            OAuthRequestLock.Release();
        }
    }

    private string? ProtectToken(string? token)
        => string.IsNullOrWhiteSpace(token) ? null : ProtectedTokenPrefix + _tokenProtector.Protect(token.Trim());

    private YandexDiskConnectionState NormalizeStoredConnection(YandexDiskConnectionState item)
    {
        var (token, tokenUnavailable) = ReadStoredToken(item.OAuthToken);
        return item with
        {
            Id = NormalizeConnectionId(item.Id),
            Name = NormalizeConnectionName(item.Name, null, 0),
            OAuthToken = token,
            RootPath = NormalizeRootPath(item.RootPath),
            TokenUnavailable = tokenUnavailable,
        };
    }

    private (string? Token, bool Unavailable) ReadStoredToken(string? storedToken)
    {
        if (string.IsNullOrWhiteSpace(storedToken))
        {
            return (null, false);
        }

        var normalized = storedToken.Trim();
        if (!normalized.StartsWith(ProtectedTokenPrefix, StringComparison.Ordinal))
        {
            return (normalized, false);
        }

        try
        {
            return (_tokenProtector.Unprotect(normalized[ProtectedTokenPrefix.Length..]), false);
        }
        catch (Exception ex) when (ex is CryptographicException or FormatException)
        {
            return (normalized, true);
        }
    }

    private static void ThrowIfTokenUnavailable(YandexDiskSettingsState settings)
    {
        if (settings.TokenUnavailable)
        {
            throw new YandexDiskOperationException(
                StatusCodes.Status409Conflict,
                "Защищённый токен Яндекс.Диска недоступен. Переподключите этот Яндекс.Диск, чтобы восстановить доступ.");
        }
    }

    private static string ReadOAuthError(string payload, string? fallback)
    {
        try
        {
            using var document = JsonDocument.Parse(payload);
            if (document.RootElement.TryGetProperty("error_description", out var description) && !string.IsNullOrWhiteSpace(description.GetString()))
            {
                return description.GetString()!;
            }
            if (document.RootElement.TryGetProperty("error", out var error) && !string.IsNullOrWhiteSpace(error.GetString()))
            {
                return error.GetString()!;
            }
        }
        catch (JsonException)
        {
            // The provider may return plain text or HTML; use the generic message below.
        }

        return string.IsNullOrWhiteSpace(fallback) ? "Яндекс не выдал OAuth-токен для Диска." : fallback;
    }

    private static string BuildAbsoluteUrl(HttpRequest request, string relativePath)
    {
        var scheme = ReadForwardedHeader(request, "X-Forwarded-Proto") ?? request.Scheme;
        var host = ReadForwardedHeader(request, "X-Forwarded-Host") ?? request.Host.Value;
        var pathBase = ReadForwardedHeader(request, "X-Forwarded-Prefix") ?? request.PathBase.Value;
        var normalizedBase = string.IsNullOrWhiteSpace(pathBase) || pathBase == "/" ? string.Empty : "/" + pathBase.Trim('/');
        var normalizedPath = relativePath.StartsWith('/') ? relativePath : "/" + relativePath;
        return $"{scheme}://{host}{normalizedBase}{normalizedPath}";
    }

    private static string? ReadForwardedHeader(HttpRequest request, string name)
        => request.Headers[name].ToString()
            .Split(',', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries)
            .FirstOrDefault();

    private static string NormalizeReturnUrl(string? value)
    {
        var normalized = value?.Trim();
        if (string.IsNullOrWhiteSpace(normalized) || normalized.Contains("://", StringComparison.Ordinal) || normalized.StartsWith("//", StringComparison.Ordinal))
        {
            return "/";
        }

        return normalized.StartsWith('/') ? normalized : "/" + normalized;
    }

    private static string BuildOAuthPopupHtml(bool success, string message, string? redirectPath = null)
    {
        var title = success ? "Яндекс.Диск подключён" : "Ошибка подключения Яндекс.Диска";
        var safeTitle = WebUtility.HtmlEncode(title);
        var safeMessage = WebUtility.HtmlEncode(message);
        var redirectJson = JsonSerializer.Serialize(redirectPath ?? "/?ppTab=settings&settingsSection=yandex-disk");
        return $$"""
<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8">
  <title>{{safeTitle}}</title>
  <style>
    body { font-family: Arial, sans-serif; padding: 24px; color: #111827; background: #f8fafc; }
    .card { max-width: 420px; margin: 10vh auto; background: white; border-radius: 16px; padding: 24px; box-shadow: 0 12px 32px rgba(15,23,42,.08); }
    h1 { font-size: 20px; margin: 0 0 12px; }
    p { margin: 0; line-height: 1.5; }
  </style>
</head>
<body>
  <div class="card"><h1>{{safeTitle}}</h1><p>{{safeMessage}}</p></div>
  <script>
    setTimeout(function () {
      if (window.opener && !window.opener.closed) { window.close(); return; }
      window.location.replace({{redirectJson}});
    }, 1200);
  </script>
</body>
</html>
""";
    }

    private static string GenerateToken(int bytesLength)
        => WebEncoders.Base64UrlEncode(RandomNumberGenerator.GetBytes(bytesLength));

    private static YandexDiskConnectionState? ResolveDefaultConnection(IReadOnlyList<YandexDiskConnectionState> connections)
    {
        if (connections.Count == 0) return null;
        return connections.FirstOrDefault(item => item.IsEnabled && !item.TokenUnavailable && !string.IsNullOrWhiteSpace(item.OAuthToken))
            ?? connections.FirstOrDefault(item => item.IsEnabled)
            ?? connections[0];
    }

    private async Task UpsertSettingAsync(string key, string value, DateTime now, CancellationToken cancellationToken)
    {
        var setting = await _db.SystemSettings.FirstOrDefaultAsync(item => item.Key == key, cancellationToken);
        if (setting is null)
        {
            _db.SystemSettings.Add(new SystemSetting
            {
                Key = key,
                Value = value,
                CreatedAt = now,
                UpdatedAt = now,
            });
            return;
        }

        setting.Value = value;
        setting.UpdatedAt = now;
    }

    private async Task RemoveSettingAsync(string key, CancellationToken cancellationToken)
    {
        var setting = await _db.SystemSettings.FirstOrDefaultAsync(item => item.Key == key, cancellationToken);
        if (setting is not null)
        {
            _db.SystemSettings.Remove(setting);
        }
    }

    private async Task<HttpResponseMessage> SendAsync(HttpMethod method, string url, string token, HttpContent? content, CancellationToken cancellationToken)
    {
        using var request = new HttpRequestMessage(method, url);
        request.Headers.Authorization = new AuthenticationHeaderValue("OAuth", token);
        request.Content = content;
        HttpResponseMessage response;
        try
        {
            response = await _httpClient.SendAsync(request, cancellationToken);
        }
        catch (HttpRequestException ex)
        {
            throw new YandexDiskOperationException(502, $"Не удалось подключиться к Яндекс.Диску. Проверьте интернет-соединение и доступность сервиса, затем повторите операцию. Техническая деталь: {ex.Message}");
        }
        catch (TaskCanceledException ex) when (!cancellationToken.IsCancellationRequested)
        {
            throw new YandexDiskOperationException(504, $"Яндекс.Диск не ответил вовремя. Сервис может быть временно недоступен, попробуйте повторить операцию позже. Техническая деталь: {ex.Message}");
        }

        await EnsureSuccessAsync(response, cancellationToken);
        return response;
    }

    private async Task<T> SendJsonAsync<T>(HttpMethod method, string url, string token, HttpContent? content, CancellationToken cancellationToken)
    {
        using var response = await SendAsync(method, url, token, content, cancellationToken);
        await using var stream = await response.Content.ReadAsStreamAsync(cancellationToken);
        var payload = await JsonSerializer.DeserializeAsync<T>(stream, JsonOptions, cancellationToken);
        return payload ?? throw new YandexDiskOperationException(502, "Яндекс.Диск вернул пустой ответ.");
    }

    private async Task SendAndDiscardAsync(
        HttpMethod method,
        string url,
        string token,
        HttpContent? content,
        CancellationToken cancellationToken)
    {
        using var response = await SendAsync(method, url, token, content, cancellationToken);
    }

    private static async Task EnsureSuccessAsync(HttpResponseMessage response, CancellationToken cancellationToken)
    {
        if (response.IsSuccessStatusCode)
        {
            return;
        }

        var message = await ReadErrorMessageAsync(response, cancellationToken);
        var userMessage = BuildYandexDiskErrorMessage((int)response.StatusCode, message);
        response.Dispose();
        throw new YandexDiskOperationException((int)response.StatusCode, userMessage);
    }

    private static async Task<string> ReadErrorMessageAsync(HttpResponseMessage response, CancellationToken cancellationToken)
    {
        var text = await response.Content.ReadAsStringAsync(cancellationToken);
        if (!string.IsNullOrWhiteSpace(text))
        {
            try
            {
                var error = JsonSerializer.Deserialize<YandexDiskErrorPayload>(text, JsonOptions);
                return error?.Message ?? error?.Description ?? text;
            }
            catch (JsonException)
            {
                return text;
            }
        }

        return $"Яндекс.Диск вернул ошибку {(int)response.StatusCode}.";
    }

    private static string BuildYandexDiskErrorMessage(int statusCode, string message)
    {
        var details = string.IsNullOrWhiteSpace(message) ? string.Empty : $" Техническая деталь: {message}";
        var normalized = message.ToLowerInvariant();

        if (statusCode == StatusCodes.Status401Unauthorized)
        {
            return $"OAuth-токен Яндекс.Диска не принят. Проверьте токен в настройках раздела «Я.Диск» и сохраните его заново.{details}";
        }

        if (statusCode == StatusCodes.Status403Forbidden)
        {
            return $"У токена Яндекс.Диска нет прав для этой операции. Проверьте доступ приложения к Диску или выпустите токен с нужными правами.{details}";
        }

        if (statusCode == 507
            || normalized.Contains("insufficient", StringComparison.Ordinal)
            || normalized.Contains("not enough", StringComparison.Ordinal)
            || normalized.Contains("no space", StringComparison.Ordinal)
            || normalized.Contains("quota", StringComparison.Ordinal)
            || normalized.Contains("мест", StringComparison.Ordinal))
        {
            return $"На Яндекс.Диске не хватает свободного места. Освободите место или подключите другой аккаунт, затем повторите операцию.{details}";
        }

        if (statusCode is StatusCodes.Status502BadGateway
            or StatusCodes.Status503ServiceUnavailable
            or StatusCodes.Status504GatewayTimeout)
        {
            return $"Яндекс.Диск временно недоступен или не отвечает. Попробуйте повторить операцию позже.{details}";
        }

        return string.IsNullOrWhiteSpace(message)
            ? $"Яндекс.Диск вернул ошибку {statusCode}."
            : message;
    }

    private static YandexDiskSettingsDto BuildSettingsDto(YandexDiskSettingsState settings)
        => new()
        {
            IsConfigured = !settings.TokenUnavailable && !string.IsNullOrWhiteSpace(settings.OAuthToken),
            RequiresReconnect = settings.TokenUnavailable,
            RootPath = settings.RootPath,
            TokenPreview = settings.TokenUnavailable ? null : BuildTokenPreview(settings.OAuthToken),
            UpdatedAt = settings.UpdatedAt,
        };

    private static YandexDiskConnectionDto BuildConnectionDto(YandexDiskConnectionState settings)
        => new()
        {
            Id = settings.Id,
            Name = settings.Name,
            IsEnabled = settings.IsEnabled,
            IsConfigured = !settings.TokenUnavailable && !string.IsNullOrWhiteSpace(settings.OAuthToken),
            RequiresReconnect = settings.TokenUnavailable,
            RootPath = settings.RootPath,
            TokenPreview = settings.TokenUnavailable ? null : BuildTokenPreview(settings.OAuthToken),
            UpdatedAt = settings.UpdatedAt,
        };

    private static string NormalizeConnectionId(string? value)
    {
        var normalized = string.IsNullOrWhiteSpace(value)
            ? Guid.NewGuid().ToString("N")
            : new string(value.Trim().Where(ch => char.IsLetterOrDigit(ch) || ch is '-' or '_').ToArray());

        return string.IsNullOrWhiteSpace(normalized) ? Guid.NewGuid().ToString("N") : normalized[..Math.Min(normalized.Length, 80)];
    }

    private static string NormalizeConnectionName(string? value, string? fallback, int existingCount)
    {
        var name = string.IsNullOrWhiteSpace(value) ? fallback : value.Trim();
        if (string.IsNullOrWhiteSpace(name))
        {
            name = existingCount > 0 ? $"Яндекс.Диск {existingCount + 1}" : DefaultConnectionName;
        }

        return name.Length > 120 ? name[..120] : name;
    }

    private static string? BuildTokenPreview(string? token)
    {
        if (string.IsNullOrWhiteSpace(token))
        {
            return null;
        }

        var trimmed = token.Trim();
        return trimmed.Length <= 8 ? "********" : $"{trimmed[..4]}...{trimmed[^4..]}";
    }

    private static string NormalizeRootPath(string? value)
    {
        var path = string.IsNullOrWhiteSpace(value) ? DefaultRootPath : value.Trim().Replace('\\', '/');
        if (!path.StartsWith("disk:", StringComparison.OrdinalIgnoreCase))
        {
            path = path.StartsWith('/') ? $"disk:{path}" : $"disk:/{path}";
        }

        if (path.Equals("disk:", StringComparison.OrdinalIgnoreCase))
        {
            return "disk:/";
        }

        while (path.Length > "disk:/".Length && path.EndsWith('/'))
        {
            path = path[..^1];
        }

        return path;
    }

    private static string NormalizeRelativePath(string? value)
    {
        var path = (value ?? string.Empty).Trim().Replace('\\', '/');
        if (path.StartsWith("disk:", StringComparison.OrdinalIgnoreCase))
        {
            path = path[5..];
        }

        path = path.Trim('/');
        if (string.IsNullOrWhiteSpace(path))
        {
            return string.Empty;
        }

        var parts = path
            .Split('/', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .ToList();

        if (parts.Any(part => part == "." || part == ".."))
        {
            throw new YandexDiskOperationException(400, "Путь не должен содержать переходы между каталогами.");
        }

        return string.Join('/', parts);
    }

    private static string NormalizeRequiredRelativePath(string? value, string message)
    {
        var path = NormalizeRelativePath(value);
        if (string.IsNullOrWhiteSpace(path))
        {
            throw new YandexDiskOperationException(400, message);
        }

        return path;
    }

    private static string NormalizeConnectionTestFolderPath(string? value)
    {
        var path = NormalizeRelativePath(value);
        if (string.IsNullOrWhiteSpace(path))
        {
            return DefaultConnectionTestFolderPath;
        }

        return path.Length > 160 ? path[..160].Trim('/') : path;
    }

    private static string BuildFullPath(string rootPath, string relativePath)
    {
        if (string.IsNullOrWhiteSpace(relativePath))
        {
            return rootPath;
        }

        return rootPath.Equals("disk:/", StringComparison.OrdinalIgnoreCase)
            ? $"disk:/{relativePath}"
            : $"{rootPath}/{relativePath}";
    }

    private static YandexDiskResourceDto MapResource(YandexDiskResourcePayload resource, string rootPath)
    {
        var relativePath = ToRelativePath(resource.Path, rootPath);
        return new YandexDiskResourceDto
        {
            Name = resource.Name ?? (string.IsNullOrEmpty(relativePath) ? Path.GetFileName(rootPath) : Path.GetFileName(relativePath)),
            Path = string.IsNullOrWhiteSpace(relativePath) ? "/" : $"/{relativePath}",
            FullPath = resource.Path ?? string.Empty,
            Type = resource.Type ?? string.Empty,
            MimeType = resource.MimeType,
            Size = resource.Size,
            Created = resource.Created,
            Modified = resource.Modified,
            PublicUrl = resource.PublicUrl,
        };
    }

    private static string ToRelativePath(string? fullPath, string rootPath)
    {
        if (string.IsNullOrWhiteSpace(fullPath))
        {
            return string.Empty;
        }

        var normalizedRoot = NormalizeRootPath(rootPath);
        if (fullPath.Equals(normalizedRoot, StringComparison.OrdinalIgnoreCase))
        {
            return string.Empty;
        }

        var prefix = normalizedRoot.EndsWith('/') ? normalizedRoot : $"{normalizedRoot}/";
        return fullPath.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)
            ? fullPath[prefix.Length..]
            : fullPath.Replace("disk:/", string.Empty, StringComparison.OrdinalIgnoreCase).Trim('/');
    }

    private static string NormalizeDisplayPath(string? path)
    {
        var relative = NormalizeRelativePath(path);
        return string.IsNullOrWhiteSpace(relative) ? "/" : $"/{relative}";
    }

    private static YandexDiskOperationResultDto BuildResult(string relativePath)
        => new()
        {
            Success = true,
            Path = string.IsNullOrWhiteSpace(relativePath) ? "/" : $"/{relativePath}",
        };

    private static YandexDiskConnectionTestStepDto BuildConnectionTestStep(string key, string name, string message)
        => new()
        {
            Key = key,
            Name = name,
            Success = true,
            Message = message,
        };

    private static YandexDiskCrmSyncSettingsDto BuildDefaultCrmSyncSettings()
        => NormalizeCrmSyncSettings(new YandexDiskCrmSyncSettingsDto
        {
            Enabled = false,
            SyncInvoices = true,
            SyncActs = true,
            SyncContracts = true,
            SyncCaseDocuments = true,
            SyncTaskFiles = false,
            OverwriteExisting = false,
            ConflictResolutionMode = ConflictModeYandexDiskMaster,
            FolderTemplate = DefaultFolderTemplate,
            FileNameTemplate = DefaultFileNameTemplate,
        });

    private static YandexDiskCrmSyncSettingsDto NormalizeCrmSyncSettings(YandexDiskCrmSyncSettingsDto settings)
    {
        var folderTemplate = NormalizeTemplate(settings.FolderTemplate, DefaultFolderTemplate, 240);
        var fileNameTemplate = NormalizeTemplate(settings.FileNameTemplate, DefaultFileNameTemplate, 180);
        var conflictMode = NormalizeConflictResolutionMode(settings.ConflictResolutionMode, settings.OverwriteExisting);
        var overwriteExisting = conflictMode == ConflictModeCrmMaster;

        return new YandexDiskCrmSyncSettingsDto
        {
            Enabled = settings.Enabled,
            SyncInvoices = settings.SyncInvoices,
            SyncActs = settings.SyncActs,
            SyncContracts = settings.SyncContracts,
            SyncCaseDocuments = settings.SyncCaseDocuments,
            SyncTaskFiles = settings.SyncTaskFiles,
            OverwriteExisting = overwriteExisting,
            ConflictResolutionMode = conflictMode,
            ConflictResolutionModeText = GetConflictResolutionModeText(conflictMode),
            FolderTemplate = folderTemplate,
            FileNameTemplate = fileNameTemplate,
            AvailableTokens = CrmSyncTemplateTokens,
            UpdatedAt = settings.UpdatedAt,
        };
    }

    private static string NormalizeConflictResolutionMode(string? value, bool overwriteExistingFallback)
    {
        if (string.Equals(value, ConflictModeCrmMaster, StringComparison.OrdinalIgnoreCase))
        {
            return ConflictModeCrmMaster;
        }

        if (string.Equals(value, ConflictModeYandexDiskMaster, StringComparison.OrdinalIgnoreCase))
        {
            return ConflictModeYandexDiskMaster;
        }

        if (string.Equals(value, ConflictModeManualConfirmation, StringComparison.OrdinalIgnoreCase))
        {
            return ConflictModeManualConfirmation;
        }

        return overwriteExistingFallback ? ConflictModeCrmMaster : ConflictModeYandexDiskMaster;
    }

    private static string GetConflictResolutionModeText(string mode)
        => mode switch
        {
            ConflictModeCrmMaster => "CRM главная",
            ConflictModeManualConfirmation => "Ручное подтверждение",
            _ => "Яндекс.Диск главный",
        };

    private static string NormalizeTemplate(string? value, string fallback, int maxLength)
    {
        var template = string.IsNullOrWhiteSpace(value) ? fallback : value.Trim().Replace('\\', '/');
        template = template.Replace("..", string.Empty, StringComparison.Ordinal).Trim('/');
        while (template.Contains("//", StringComparison.Ordinal))
        {
            template = template.Replace("//", "/", StringComparison.Ordinal);
        }

        if (string.IsNullOrWhiteSpace(template))
        {
            template = fallback;
        }

        return template.Length > maxLength ? template[..maxLength] : template;
    }

    private async Task EnsureFolderPathAsync(YandexDiskSettingsState settings, string folderPath, CancellationToken cancellationToken)
    {
        await EnsureRootPathAsync(settings, cancellationToken);
        var normalizedFolder = NormalizeRelativePath(folderPath);
        if (string.IsNullOrWhiteSpace(normalizedFolder))
        {
            return;
        }

        var token = settings.OAuthToken!;
        var accumulated = string.Empty;
        foreach (var part in normalizedFolder.Split('/', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
        {
            accumulated = string.IsNullOrWhiteSpace(accumulated) ? part : $"{accumulated}/{part}";
            var fullPath = BuildFullPath(settings.RootPath, accumulated);
            try
            {
                await SendAndDiscardAsync(
                    HttpMethod.Put,
                    $"{ApiBaseUrl}/resources?path={Uri.EscapeDataString(fullPath)}",
                    token,
                    null,
                    cancellationToken);
            }
            catch (YandexDiskOperationException ex) when (ex.StatusCode == 409)
            {
                // Folder already exists.
            }
        }
    }

    private async Task EnsureRootPathAsync(YandexDiskSettingsState settings, CancellationToken cancellationToken)
    {
        var normalizedRoot = NormalizeRootPath(settings.RootPath);
        var relativeRoot = NormalizeRelativePath(normalizedRoot);
        if (string.IsNullOrWhiteSpace(relativeRoot))
        {
            return;
        }

        var token = settings.OAuthToken!;
        var accumulated = string.Empty;
        foreach (var part in relativeRoot.Split('/', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
        {
            accumulated = string.IsNullOrWhiteSpace(accumulated) ? part : $"{accumulated}/{part}";
            try
            {
                await SendAndDiscardAsync(
                    HttpMethod.Put,
                    $"{ApiBaseUrl}/resources?path={Uri.EscapeDataString($"disk:/{accumulated}")}",
                    token,
                    null,
                    cancellationToken);
            }
            catch (YandexDiskOperationException ex) when (ex.StatusCode == StatusCodes.Status409Conflict)
            {
                // Folder already exists.
            }
        }
    }

    private static bool IsCrmDocumentKindEnabled(YandexDiskCrmSyncSettingsDto settings, string kind)
        => kind switch
        {
            "invoice" => settings.SyncInvoices,
            "act" => settings.SyncActs,
            "contract" => settings.SyncContracts,
            "caseDocument" => settings.SyncCaseDocuments,
            "taskFile" => settings.SyncTaskFiles,
            _ => false,
        };

    private static bool ResolveCrmOverwrite(bool? explicitOverwrite, YandexDiskCrmSyncSettingsDto settings)
        => explicitOverwrite ?? settings.ConflictResolutionMode switch
        {
            ConflictModeCrmMaster => true,
            ConflictModeYandexDiskMaster => false,
            ConflictModeManualConfirmation => false,
            _ => settings.OverwriteExisting,
        };

    private static string BuildCrmConflictMessage(string conflictMode)
        => conflictMode switch
        {
            ConflictModeManualConfirmation => "На Яндекс.Диске уже есть файл с таким именем. Выберите перезапись вручную или измените правило конфликтов в настройках Я.Диска.",
            ConflictModeYandexDiskMaster => "На Яндекс.Диске уже есть файл с таким именем. По текущему правилу Яндекс.Диск главный, поэтому файл CRM не перезаписан.",
            _ => "На Яндекс.Диске уже есть файл с таким именем.",
        };

    private static IReadOnlyList<YandexDiskCrmDocumentUpload> BuildCrmPreviewSamples()
    {
        var date = new DateTime(2026, 6, 1);
        return
        [
            new YandexDiskCrmDocumentUpload(
                Stream.Null,
                "application/pdf",
                "invoice-INV-001.pdf",
                "invoice",
                "Счет",
                "INV-001",
                date,
                "Счет за юридические услуги",
                "ООО Клиент",
                "Юркомпания",
                "А40-12345/2026",
                "Взыскание задолженности"),
            new YandexDiskCrmDocumentUpload(
                Stream.Null,
                "application/pdf",
                "act-ACT-001.pdf",
                "act",
                "Акт",
                "ACT-001",
                date,
                "Акт оказанных услуг",
                "ООО Клиент",
                "Юркомпания",
                "А40-12345/2026",
                "Взыскание задолженности"),
            new YandexDiskCrmDocumentUpload(
                Stream.Null,
                "application/pdf",
                "contract-CTR-001.pdf",
                "contract",
                "Договор",
                "CTR-001",
                date,
                "Договор на сопровождение",
                "ООО Клиент",
                "Юркомпания",
                null,
                "Договор на сопровождение"),
            new YandexDiskCrmDocumentUpload(
                Stream.Null,
                "application/pdf",
                "iskovoe-zayavlenie.pdf",
                "caseDocument",
                "Документ дела",
                "CASE-DOC-001",
                date,
                "Исковое заявление",
                "ООО Клиент",
                "Юркомпания",
                "А40-12345/2026",
                "Взыскание задолженности"),
            new YandexDiskCrmDocumentUpload(
                Stream.Null,
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                "poruchenie.docx",
                "taskFile",
                "Файл задачи",
                "TASK-FILE-001",
                date,
                "Поручение юристу",
                "ООО Клиент",
                "Юркомпания",
                "А40-12345/2026",
                "Взыскание задолженности"),
        ];
    }

    private static YandexDiskCrmSyncPreviewItemDto BuildPreviewItem(
        YandexDiskCrmSyncSettingsDto settings,
        string rootPath,
        YandexDiskCrmDocumentUpload sample)
    {
        var tokens = BuildCrmDocumentTokens(sample);
        var folderPath = ApplyCrmTemplate(settings.FolderTemplate, tokens, isFileName: false);
        var fileName = ApplyCrmTemplate(settings.FileNameTemplate, tokens, isFileName: true);
        fileName = EnsureFileExtension(fileName, sample.OriginalFileName);
        var targetPath = string.IsNullOrWhiteSpace(folderPath) ? fileName : $"{folderPath}/{fileName}";
        var overwrite = ResolveCrmOverwrite(sample.OverwriteExisting, settings);
        var operation = settings.ConflictResolutionMode == ConflictModeManualConfirmation
            ? "manual-confirmation"
            : overwrite ? "create-or-update" : "create";
        var operationText = settings.ConflictResolutionMode == ConflictModeManualConfirmation
            ? "Создать, при конфликте запросить подтверждение"
            : overwrite ? "Создать или обновить файл" : "Создать новый файл";
        return new YandexDiskCrmSyncPreviewItemDto
        {
            DocumentKind = sample.DocumentKind,
            DocumentType = sample.DocumentType,
            Enabled = IsCrmDocumentKindEnabled(settings, sample.DocumentKind),
            OriginalFileName = sample.OriginalFileName,
            TargetPath = $"/{targetPath}",
            FullPath = BuildFullPath(rootPath, targetPath),
            Operation = operation,
            OperationText = operationText,
        };
    }

    private static Dictionary<string, string> BuildCrmDocumentTokens(YandexDiskCrmDocumentUpload upload)
        => new(StringComparer.OrdinalIgnoreCase)
        {
            ["clientName"] = upload.ClientName ?? string.Empty,
            ["legalEntityName"] = upload.LegalEntityName ?? string.Empty,
            ["caseNumber"] = upload.CaseNumber ?? string.Empty,
            ["caseTitle"] = upload.CaseTitle ?? string.Empty,
            ["documentType"] = upload.DocumentType,
            ["documentNumber"] = upload.DocumentNumber ?? string.Empty,
            ["documentDate"] = upload.DocumentDate?.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture) ?? DateTime.UtcNow.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
            ["documentTitle"] = upload.DocumentTitle,
        };

    private static string ApplyCrmTemplate(string template, IReadOnlyDictionary<string, string> tokens, bool isFileName)
    {
        var value = template;
        foreach (var token in CrmSyncTemplateTokens)
        {
            var replacement = tokens.TryGetValue(token, out var tokenValue) ? tokenValue : string.Empty;
            value = value.Replace($"{{{token}}}", replacement, StringComparison.OrdinalIgnoreCase);
        }

        var segments = value
            .Replace('\\', '/')
            .Split('/', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .Select(SanitizePathSegment)
            .Where(segment => !string.IsNullOrWhiteSpace(segment))
            .ToList();

        if (segments.Count == 0)
        {
            return isFileName ? "document" : string.Empty;
        }

        return isFileName ? segments[^1] : string.Join('/', segments);
    }

    private static string SanitizePathSegment(string value)
    {
        var invalid = Path.GetInvalidFileNameChars();
        var builder = new StringBuilder(value.Length);
        foreach (var ch in value.Trim())
        {
            builder.Append(invalid.Contains(ch) || ch == '/' || ch == '\\' ? '_' : ch);
        }

        var result = builder.ToString().Trim(' ', '.');
        return string.IsNullOrWhiteSpace(result) ? "document" : result;
    }

    private static string EnsureFileExtension(string fileName, string originalFileName)
    {
        var extension = Path.GetExtension(originalFileName);
        if (string.IsNullOrWhiteSpace(extension) || !string.IsNullOrWhiteSpace(Path.GetExtension(fileName)))
        {
            return fileName;
        }

        return $"{fileName}{extension}";
    }

    private static string DecodeText(byte[] content)
    {
        if (content.Length >= 3 && content[0] == 0xEF && content[1] == 0xBB && content[2] == 0xBF)
        {
            return Encoding.UTF8.GetString(content, 3, content.Length - 3);
        }

        return Encoding.UTF8.GetString(content);
    }

    private abstract record YandexDiskSettingsState(
        string Id,
        string Name,
        string? OAuthToken,
        string RootPath,
        bool IsEnabled,
        DateTime? UpdatedAt)
    {
        [JsonIgnore]
        public bool TokenUnavailable { get; init; }
    }

    private sealed record YandexDiskConnectionState(
        string Id,
        string Name,
        string? OAuthToken,
        string RootPath,
        bool IsEnabled,
        DateTime? UpdatedAt) : YandexDiskSettingsState(Id, Name, OAuthToken, RootPath, IsEnabled, UpdatedAt);

    private sealed record YandexOAuthSettings(bool Enabled, string? ClientId, string? ClientSecret)
    {
        public bool Ready => Enabled && !string.IsNullOrWhiteSpace(ClientId) && !string.IsNullOrWhiteSpace(ClientSecret);
    }

    private sealed record YandexDiskOAuthRequestState(
        string State,
        int UserId,
        string ConnectionId,
        string Name,
        string RootPath,
        bool IsEnabled,
        string ReturnUrl,
        string Status,
        string? Error,
        DateTime CreatedAt,
        DateTime ExpiresAt,
        DateTime? CompletedAt);

    private sealed class YandexDiskLinkPayload
    {
        public string Href { get; set; } = string.Empty;
    }

    private sealed class YandexDiskResourcePayload
    {
        public string? Name { get; set; }
        public string? Path { get; set; }
        public string? Type { get; set; }
        [JsonPropertyName("resource_id")]
        public string? ResourceId { get; set; }
        [JsonPropertyName("mime_type")]
        public string? MimeType { get; set; }
        public long? Size { get; set; }
        public DateTime? Created { get; set; }
        public DateTime? Modified { get; set; }
        [JsonPropertyName("public_url")]
        public string? PublicUrl { get; set; }
        [JsonPropertyName("_embedded")]
        public YandexDiskEmbeddedPayload? Embedded { get; set; }
    }

    private sealed class YandexDiskEmbeddedPayload
    {
        public List<YandexDiskResourcePayload> Items { get; set; } = [];
        public int Limit { get; set; }
        public int Offset { get; set; }
        public int Total { get; set; }
    }

    private sealed class YandexDiskErrorPayload
    {
        public string? Message { get; set; }
        public string? Description { get; set; }
    }
}
