using Microsoft.AspNetCore.Mvc;

namespace PayPlanner.Api.Controllers.V2;

public partial class CasesV2Controller
{
    private async Task<IActionResult> WriteRegistryPdfAsync(
        Func<Task<RegistryReportQuery>> prepare,
        CancellationToken ct, RegistryPaymentFilter? paymentFilter, string downloadName = "cases-registry")
    {
        var workspace = Directory.CreateTempSubdirectory("pp_case_registry_pdf_");
        var htmlPath = Path.Combine(workspace.FullName, "registry.html");
        var pdfPath = Path.Combine(workspace.FullName, "registry.pdf");
        string? downloadPath = null;
        CaseStatusClock clock = default;
        var handedOff = false;
        try
        {
            try
            {
                var error = await ReadRegistrySnapshotAsync(WriteSnapshotAsync, ct);
                if (error is not null) return error;

                // Chromium reads only the prepared file. Release the database snapshot before rendering.
                await _pdfService!.RenderFileAsync(htmlPath, pdfPath, ct);
                if (new FileInfo(pdfPath).Length == 0) throw new InvalidDataException("PDF реестра дел пуст.");
                if (!OperatingSystem.IsWindows()) System.IO.File.SetUnixFileMode(pdfPath, UnixFileMode.UserRead | UnixFileMode.UserWrite);
                var destination = GetRegistryExportTempPath("pdf");
                System.IO.File.Move(pdfPath, destination);
                downloadPath = destination;
            }
            finally
            {
                workspace.Delete(recursive: true);
            }

            var name = $"{downloadName}-{FormatUserExportTimestamp(clock.NowLocal)}.pdf";
            var pdf = new FileStream(downloadPath!, FileMode.Open, FileAccess.Read, FileShare.Read, bufferSize: 81920,
                FileOptions.Asynchronous | FileOptions.SequentialScan | FileOptions.DeleteOnClose);
            handedOff = true;
            return File(pdf, "application/pdf", name);
        }
        finally
        {
            if (!handedOff && downloadPath is not null) System.IO.File.Delete(downloadPath);
        }

        async Task<IActionResult?> WriteSnapshotAsync()
        {
            var (query, paymentsVisibility, contractLinks, error) = await prepare();
            if (error is not null) return error;
            if (_pdfService is null) return Problem("Сервис формирования PDF недоступен.");

            clock = await ResolveCaseStatusClockAsync(ct);
            var rows = ReadRegistryExportRowsAsync(query!, paymentsVisibility, ct, paymentFilter, contractLinks);
            await using var source = new FileStream(htmlPath, FileMode.CreateNew, FileAccess.Write, FileShare.None,
                bufferSize: 81920, FileOptions.Asynchronous | FileOptions.SequentialScan);
            var finance = await ResolveRegistryFinanceAccessAsync(paymentsVisibility, ct);
            await WriteRegistryPrintHtmlAsync(rows, finance, clock.NowLocal, clock.TimeZone, source, ct,
                await ShowRegistryGeneratedAtAsync(ct), splitTables: true);
            return null;
        }
    }
}
