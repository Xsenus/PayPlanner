namespace PayPlanner.Api.Services.Invoices;

public interface IInvoiceDocumentPdfService
{
    Task<byte[]> RenderAsync(string html, CancellationToken ct = default);

    async Task RenderFileAsync(string htmlPath, string pdfPath, CancellationToken ct = default)
    {
        var html = await File.ReadAllTextAsync(htmlPath, ct);
        var bytes = await RenderAsync(html, ct);
        await File.WriteAllBytesAsync(pdfPath, bytes, ct);
    }
}
