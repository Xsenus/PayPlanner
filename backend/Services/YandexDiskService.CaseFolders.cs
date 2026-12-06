using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services.Storage;

namespace PayPlanner.Api.Services;

public sealed record YandexDiskCaseFolderLocation(string ConnectionId, string AccountUid, string FolderPath);

public sealed partial class YandexDiskService
{
    private const string DiskPathPrefix = "disk:/";

    public async Task<IReadOnlyList<CaseYandexDiskConnectionOptionDto>> ListCaseFolderConnectionsAsync(CancellationToken ct)
    {
        var connections = await LoadConnectionsAsync(ct, persistLegacySettings: false);
        return connections.Where(item => item.IsEnabled && !item.IsReadOnly
                && !item.TokenUnavailable && !string.IsNullOrWhiteSpace(item.OAuthToken))
            .Select(item => new CaseYandexDiskConnectionOptionDto(item.Id, item.Name, item.RootPath)).ToArray();
    }

    public async Task<YandexDiskCaseFolderLocation> VerifyCaseFolderAsync(string connectionId, string folder, CancellationToken ct)
    {
        if (connectionId.Length is 0 or > 80 || connectionId.Any(c => !char.IsLetterOrDigit(c) && c is not ('-' or '_'))
            || !IsCaseFolderRelativePath(folder))
        {
            throw new YandexDiskOperationException(400, "Укажите существующее подключение и относительный путь папки.");
        }

        var settings = await LoadConfiguredConnectionAsync(connectionId, ct, persistLegacySettings: false);
        RequireWritableConnection(settings);
        var fullPath = BuildCaseFolderPath(GetCaseFolderConnectionRoot(settings.RootPath), folder);
        if (fullPath.Length > 2048)
            throw new YandexDiskOperationException(400, "Путь папки слишком длинный.");
        var uid = await GetCaseFolderAccountUidAsync(settings, ct);
        await ReadCaseFolderPageAsync(settings, fullPath, string.Empty, 1, 0, ct);
        await EnsureCaseFolderConnectionUnchangedAsync(settings, ct);
        return new(settings.Id, uid, fullPath);
    }

    public async Task<CaseYandexDiskFolderPageDto> ListCaseFolderAsync(
        YandexDiskCaseFolderLocation location, string? path, int limit, int offset, CancellationToken ct)
    {
        var relative = path ?? string.Empty;
        if (!IsCaseFolderRelativePath(relative) || limit is < 1 or > 100 || offset < 0)
            throw new YandexDiskOperationException(400, "Укажите относительный путь и допустимую страницу папки.");

        var settings = await LoadCaseFolderConnectionAsync(location, ct);
        var result = await ReadCaseFolderPageAsync(settings, location.FolderPath, relative, limit, offset, ct);
        var folder = BuildCaseFolderPath(location.FolderPath, relative);
        var protectedNames = await FindManagedCopyNamesAsync(location.AccountUid, folder,
            result.Items.Where(item => item.Type == "file").Select(item => item.Name), ct);
        await EnsureCaseFolderConnectionUnchangedAsync(settings, ct);
        return protectedNames.Count == 0 ? result
            : result with { Items = result.Items.Where(item => item.Type != "file" || !protectedNames.Contains(item.Name)).ToArray() };
    }

    public async Task<YandexDiskStreamDownload> OpenCaseFolderFileAsync(
        YandexDiskCaseFolderLocation location, string path, CancellationToken ct)
    {
        if (path.Length == 0 || !IsCaseFolderRelativePath(path))
            throw new YandexDiskOperationException(400, "Укажите относительный путь файла.");
        var fullPath = BuildCaseFolderPath(location.FolderPath, path);
        if (fullPath.Length > 2048)
            throw new YandexDiskOperationException(400, "Путь файла слишком длинный.");

        var settings = await LoadCaseFolderConnectionAsync(location, ct);
        var separator = path.LastIndexOf('/');
        var folder = separator < 0 ? location.FolderPath : BuildCaseFolderPath(location.FolderPath, path[..separator]);
        var name = path[(separator + 1)..];
        async Task RequireUserFileAsync()
        {
            if ((await FindManagedCopyNamesAsync(location.AccountUid, folder, [name], ct)).Contains(name))
                throw new YandexDiskOperationException(404, "Файл недоступен.");
        }

        await RequireUserFileAsync();
        var resource = await SendJsonAsync<YandexDiskResourcePayload>(HttpMethod.Get,
            $"{ApiBaseUrl}/resources?path={Uri.EscapeDataString(fullPath)}&fields=path,type,size",
            settings.OAuthToken!, null, ct);
        if (!string.Equals(resource.Path, fullPath, StringComparison.Ordinal))
            throw InvalidCaseFolderResponse();
        if (resource.Type != "file")
            throw new YandexDiskOperationException(400, "Выберите файл для скачивания.");
        if (resource.Size is null or < 0)
            throw InvalidCaseFolderResponse();

        var download = await OpenReadAtDiskPathAsync(settings, fullPath, name, resource.Size, ct);
        try
        {
            await RequireUserFileAsync();
            await EnsureCaseFolderAccountAsync(settings, location.AccountUid, ct);
            await EnsureCaseFolderConnectionUnchangedAsync(settings, ct);
            return download;
        }
        catch
        {
            await download.DisposeAsync();
            throw;
        }
    }

    private async Task<HashSet<string>> FindManagedCopyNamesAsync(
        string accountUid, string folder, IEnumerable<string> names, CancellationToken ct)
    {
        var ids = names.Select(CaseFolderReplicaPlan.ReadFileOperationId).OfType<Guid>().Distinct().ToArray();
        if (ids.Length == 0) return new(StringComparer.Ordinal);

        var operations = await _db.StorageOperations.AsNoTracking().Where(operation =>
            ids.Contains(operation.Id) && operation.ProviderKey == "yandex-disk"
            && operation.OperationType == StorageOperationTypes.ReplicateCaseFolder).ToArrayAsync(ct);
        return operations.Where(operation =>
        {
            var plan = CaseFolderReplicaPlan.Parse(operation);
            // An unreadable receipt cannot establish that a recorded copy belongs to another folder.
            return plan is null || (plan.MayHaveDispatched
                && plan.Location.AccountUid == accountUid && plan.Location.FolderPath == folder);
        }).Select(operation => CaseFolderReplicaPlan.FileName(operation.Id)).ToHashSet(StringComparer.Ordinal);
    }

    internal async Task UploadCaseFolderReplicaAsync(YandexDiskCaseFolderLocation location, string child, Stream content,
        string contentType, Func<CancellationToken, Task<bool>> beforePut, CancellationToken ct)
    {
        var fullPath = CaseFolderFilePath(location, child);
        var settings = await LoadCaseFolderConnectionAsync(location, ct, requiresWriteAccess: true);
        await ReadCaseFolderPageAsync(settings, location.FolderPath, string.Empty, 1, 0, ct);
        await UploadFullPathAsync(settings, fullPath, content, contentType, false, ct, async token =>
        {
            await EnsureCaseFolderConnectionUnchangedAsync(settings, token);
            if (!await beforePut(token)) return false;
            await EnsureCaseFolderConnectionUnchangedAsync(settings, token);
            return true;
        });
    }

    internal async Task<bool> VerifyCaseFolderReplicaAsync(YandexDiskCaseFolderLocation location, string child,
        long expectedSize, string expectedSha, CancellationToken ct)
    {
        var fullPath = CaseFolderFilePath(location, child);
        var settings = await LoadCaseFolderConnectionAsync(location, ct);
        await using var file = await OpenReadAtDiskPathAsync(settings, fullPath, child, expectedSize: null, ct);
        if (file.SizeBytes != expectedSize) return false;

        using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        var buffer = new byte[81920];
        long size = 0;
        int count;
        while ((count = await file.Content.ReadAsync(buffer, ct)) > 0)
        {
            if (count > expectedSize - size) return false;
            size += count;
            hash.AppendData(buffer, 0, count);
        }

        if (size != expectedSize || !string.Equals(Convert.ToHexString(hash.GetHashAndReset()), expectedSha, StringComparison.OrdinalIgnoreCase))
            return false;
        var uid = await GetCaseFolderAccountUidAsync(settings, ct);
        await EnsureCaseFolderConnectionUnchangedAsync(settings, ct);
        return string.Equals(uid, location.AccountUid, StringComparison.Ordinal);
    }

    internal async Task<FileStream?> StageCaseFolderReplicaReadAsync(YandexDiskCaseFolderLocation location, string child,
        long size, Func<Stream, CancellationToken, Task<FileStream?>> stage, CancellationToken ct)
    {
        var fullPath = CaseFolderFilePath(location, child);
        var settings = await LoadCaseFolderConnectionAsync(location, ct);
        FileStream? staged = null;
        try
        {
            await using (var file = await OpenReadAtDiskPathAsync(settings, fullPath, child, size, ct))
                staged = await stage(file.Content, ct);
            if (staged is null) return null;

            await EnsureCaseFolderAccountAsync(settings, location.AccountUid, ct);
            await EnsureCaseFolderConnectionUnchangedAsync(settings, ct);
            var result = staged;
            staged = null;
            return result;
        }
        finally
        {
            if (staged is not null) await staged.DisposeAsync();
        }
    }

    private static string CaseFolderFilePath(YandexDiskCaseFolderLocation location, string child)
    {
        var path = BuildCaseFolderPath(location.FolderPath, child);
        if (child.Length == 0 || child.Contains('/') || !IsCaseFolderRelativePath(child) || path.Length > 2048)
            throw new YandexDiskOperationException(400, "Укажите допустимое имя файла в папке дела.");
        return path;
    }

    private async Task<YandexDiskSettingsState> LoadCaseFolderConnectionAsync(
        YandexDiskCaseFolderLocation location, CancellationToken ct, bool requiresWriteAccess = false)
    {
        var settings = await LoadConfiguredConnectionAsync(location.ConnectionId, ct, persistLegacySettings: false);
        if (requiresWriteAccess) RequireWritableConnection(settings);
        var root = GetCaseFolderConnectionRoot(settings.RootPath);
        var folder = location.FolderPath;
        if (!folder.StartsWith(DiskPathPrefix, StringComparison.Ordinal)
            || !IsCaseFolderRelativePath(folder[DiskPathPrefix.Length..])
            || (!string.Equals(folder, root, StringComparison.Ordinal)
                && !folder.StartsWith(ChildPrefix(root), StringComparison.Ordinal)))
        {
            throw new YandexDiskOperationException(409, "Папка дела больше не входит в корень подключения.");
        }

        await EnsureCaseFolderAccountAsync(settings, location.AccountUid, ct);
        return settings;
    }

    private async Task EnsureCaseFolderAccountAsync(YandexDiskSettingsState settings, string accountUid, CancellationToken ct)
    {
        if (!string.Equals(await GetCaseFolderAccountUidAsync(settings, ct), accountUid, StringComparison.Ordinal))
            throw new YandexDiskOperationException(409, "Владелец подключения изменился. Проверьте привязку папки дела.");
    }

    private async Task<CaseYandexDiskFolderPageDto> ReadCaseFolderPageAsync(
        YandexDiskSettingsState settings, string folder, string relative, int limit, int offset, CancellationToken ct)
    {
        var fullPath = BuildCaseFolderPath(folder, relative);
        if (fullPath.Length > 2048)
            throw new YandexDiskOperationException(400, "Путь папки слишком длинный.");

        // Browsing an existing case folder must never create the connection root.
        var resource = await SendJsonAsync<YandexDiskResourcePayload>(HttpMethod.Get,
            $"{ApiBaseUrl}/resources?path={Uri.EscapeDataString(fullPath)}&limit={limit}&offset={offset}",
            settings.OAuthToken!, null, ct);
        if (!string.Equals(resource.Path, fullPath, StringComparison.Ordinal))
            throw InvalidCaseFolderResponse();
        if (resource.Type != "dir")
            throw new YandexDiskOperationException(400, "По указанному пути находится файл. Выберите папку.");
        if (resource.Embedded is not { Items: { } items } embedded || embedded.Offset != offset
            || embedded.Limit != limit || embedded.Total < 0 || items.Count > limit
            || (items.Count > 0 && (long)offset + items.Count > embedded.Total))
        {
            throw InvalidCaseFolderResponse();
        }

        var prefix = ChildPrefix(fullPath);
        var result = new List<CaseYandexDiskResourceDto>(items.Count);
        foreach (var item in items)
        {
            if (item?.Path is not { } itemPath || !itemPath.StartsWith(prefix, StringComparison.Ordinal)
                || item.Type is not ("dir" or "file"))
            {
                throw InvalidCaseFolderResponse();
            }

            var name = itemPath[prefix.Length..];
            if (name.Length == 0 || name.Contains('/') || !IsCaseFolderRelativePath(name) || itemPath.Length > 2048)
                throw InvalidCaseFolderResponse();
            var casePath = relative.Length == 0 ? name : $"{relative}/{name}";
            result.Add(new(name, casePath, item.Type, item.Size, item.Modified));
        }

        return new(relative, result, limit, offset, embedded.Total) { IsReadOnly = settings.IsReadOnly };
    }

    private async Task<string> GetCaseFolderAccountUidAsync(YandexDiskSettingsState settings, CancellationToken ct)
    {
        using var payload = await SendJsonAsync<JsonDocument>(HttpMethod.Get, $"{ApiBaseUrl}?fields=user.uid", settings.OAuthToken!, null, ct);
        return ReadDiskAccountUid(payload.RootElement) ?? throw InvalidCaseFolderResponse();
    }

    private async Task EnsureCaseFolderConnectionUnchangedAsync(YandexDiskSettingsState settings, CancellationToken ct)
    {
        if (await LoadConfiguredConnectionAsync(settings.Id, ct, persistLegacySettings: false) != settings)
            throw new YandexDiskOperationException(409, "Подключение изменилось. Повторно откройте папку дела.");
    }

    private static string? ReadDiskAccountUid(JsonElement root)
        => root.ValueKind == JsonValueKind.Object
            && root.TryGetProperty("user", out var user) && user.ValueKind == JsonValueKind.Object
            && user.TryGetProperty("uid", out var value) && value.ValueKind == JsonValueKind.String
            && value.GetString() is { Length: > 0 and <= 128 } uid && uid.All(c => c is >= '0' and <= '9')
            ? uid : null;

    private static string GetCaseFolderConnectionRoot(string path)
    {
        if (!path.StartsWith(DiskPathPrefix, StringComparison.OrdinalIgnoreCase)
            || !IsCaseFolderRelativePath(path[DiskPathPrefix.Length..]))
            throw new YandexDiskOperationException(409, "Проверьте корень подключения Яндекс.Диска.");
        return DiskPathPrefix + path[DiskPathPrefix.Length..];
    }

    internal static bool IsCaseFolderRelativePath(string path)
        => path.Length <= 2048 && !path.Contains('\\') && !path.Contains(':') && !path.Any(char.IsControl)
            && (path.Length == 0 || path.Split('/').All(part => part.Length != 0 && part is not ("." or "..")));

    private static string ChildPrefix(string path) => path.EndsWith('/') ? path : path + '/';

    private static string BuildCaseFolderPath(string root, string relative)
        => relative.Length == 0 ? root : ChildPrefix(root) + relative;

    private static YandexDiskOperationException InvalidCaseFolderResponse()
        => new(502, "Яндекс.Диск не подтвердил папку или владельца подключения.");
}
