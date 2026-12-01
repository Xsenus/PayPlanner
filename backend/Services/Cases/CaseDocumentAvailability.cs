using PayPlanner.Api.Services.Storage;

namespace PayPlanner.Api.Services;

internal static class CaseDocumentAvailability
{
    public static async Task<bool> ExistsAsync(int id, string path, string fileName, string contentType,
        ICaseDocumentStorage? localStorage, IProductStorageReader? productStorage, CancellationToken ct)
    {
        if (productStorage is not null)
        {
            var result = await productStorage.OpenReadAsync(LegacyStorageSources.CaseDocuments, id, fileName, contentType, ct);
            await using var file = result.File;
            if (result.Status != ProductStorageReadStatus.Legacy)
                return result.Status == ProductStorageReadStatus.Available && file is not null;
        }

        try
        {
            return localStorage?.Exists(path) == true;
        }
        catch (Exception error) when (error is InvalidOperationException or ArgumentException or NotSupportedException)
        {
            return false;
        }
    }
}
