using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;

namespace PayPlanner.Api.Services.Acts;

internal static class ActDocumentPrint
{
    internal const string SettingsKey = "acts.documentTemplates";

    internal static IQueryable<Act> IncludeDetails(IQueryable<Act> acts)
        => acts
            .Include(act => act.Client)
                .ThenInclude(client => client!.Addresses)
            .Include(act => act.Client)
                .ThenInclude(client => client!.Passports)
            .Include(act => act.LegalEntity)
                .ThenInclude(entity => entity!.Addresses)
            .Include(act => act.Responsible)
            .Include(act => act.LineItems)
            .Include(act => act.Invoice)
                .ThenInclude(invoice => invoice!.Client)
                    .ThenInclude(client => client!.Addresses)
            .Include(act => act.Invoice)
                .ThenInclude(invoice => invoice!.Client)
                    .ThenInclude(client => client!.Passports)
            .Include(act => act.Invoice)
                .ThenInclude(invoice => invoice!.ExpenseClient)
                    .ThenInclude(client => client!.Addresses)
            .Include(act => act.Invoice)
                .ThenInclude(invoice => invoice!.ExpenseClient)
                    .ThenInclude(client => client!.Passports)
            .Include(act => act.Invoice)
                .ThenInclude(invoice => invoice!.LegalEntity)
                    .ThenInclude(entity => entity!.Addresses)
            .Include(act => act.Invoice)
                .ThenInclude(invoice => invoice!.ExpenseLegalEntity)
                    .ThenInclude(entity => entity!.Addresses)
            .Include(act => act.Invoice)
                .ThenInclude(invoice => invoice!.ClientCase)
            .Include(act => act.Invoice)
                .ThenInclude(invoice => invoice!.InvoiceClientCases)
                    .ThenInclude(link => link.ClientCase);

    internal static async Task<InvoiceDocumentTemplateSettingsDto> ReadSettingsAsync(PaymentContext db, CancellationToken ct)
    {
        var raw = await db.SystemSettings.AsNoTracking().Where(setting => setting.Key == SettingsKey)
            .Select(setting => setting.Value).FirstOrDefaultAsync(ct);
        var storage = ActDocumentTemplateEngine.Deserialize(raw);
        return storage is null ? ActDocumentTemplateEngine.CreateDefaultSettings() : ActDocumentTemplateEngine.CreateResponse(storage);
    }

    internal static InvoiceDocumentTemplateDto SelectTemplate(InvoiceDocumentTemplateSettingsDto settings)
        => settings.Templates.FirstOrDefault(template =>
            string.Equals(template.Key, settings.ActiveTemplateKey, StringComparison.OrdinalIgnoreCase)) ?? settings.Templates[0];
}
