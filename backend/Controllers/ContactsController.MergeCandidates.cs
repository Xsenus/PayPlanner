using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;

namespace PayPlanner.Api.Controllers;

public partial class ContactsController
{
    // Only the matching fields are needed here. Preview and merge reload both
    // records and check the actor's permissions independently of these results.
    private async Task<List<ContactDirectoryItemDto>> ReadMergeCandidatesAsync(
        DataVisibilityAccess? clientAccess,
        DataVisibilityAccess? legalAccess,
        CancellationToken ct)
    {
        var items = new List<ContactDirectoryItemDto>();
        var visibleClients = new HashSet<int>();
        var visibleOrganizations = new HashSet<int>();
        if (clientAccess is not null)
        {
            var clients = _db.Clients.AsNoTracking().ApplyClientVisibility(clientAccess)
                .Where(x => x.IsActive)
                .Select(x => new { x.Id, x.Name, x.Phone, x.Email, x.Notes, x.CreatedAt });
            await foreach (var client in clients.AsAsyncEnumerable().WithCancellation(ct))
            {
                // Secondary client phones and emails live inside the profile.
                // The profile itself must not be sent to the matching dialog.
                var profile = GetOrCreateClientProfileObject(client.Notes);
                visibleClients.Add(client.Id);
                items.Add(new ContactDirectoryItemDto
                {
                    SourceType = "client",
                    Category = "client",
                    SourceId = client.Id,
                    LinkedClientId = client.Id,
                    HasFullProfile = true,
                    FullName = client.Name,
                    Phones = ReadProfileStringArray(profile, "phones", client.Phone),
                    Emails = ReadProfileStringArray(profile, "emails", client.Email),
                    IsActive = true,
                    SyncToPhonebook = ReadProfileBool(profile, "syncToPhonebook", true),
                    CreatedAt = client.CreatedAt,
                });
            }
        }

        if (legalAccess is not null)
        {
            var organizations = _db.LegalEntities.AsNoTracking().ApplyLegalEntityVisibility(legalAccess)
                .Select(x => new { x.Id, x.ShortName, x.Inn, x.Phone, x.Email, x.ContactPhonesJson, x.ContactEmailsJson, x.CreatedAt });
            await foreach (var organization in organizations.AsAsyncEnumerable().WithCancellation(ct))
            {
                visibleOrganizations.Add(organization.Id);
                items.Add(new ContactDirectoryItemDto
                {
                    SourceType = "legal",
                    Category = "legal",
                    ContactType = "Organization",
                    SourceId = organization.Id,
                    LinkedLegalEntityId = organization.Id,
                    HasFullProfile = true,
                    FullName = organization.ShortName,
                    Inn = organization.Inn,
                    Phones = DeserializeStringList(organization.ContactPhonesJson, organization.Phone),
                    Emails = DeserializeStringList(organization.ContactEmailsJson, organization.Email),
                    IsActive = true,
                    CreatedAt = organization.CreatedAt,
                });
            }
        }

        if (clientAccess is not null)
        {
            var contacts = BuildVisibleExternalContactsQuery(clientAccess).AsNoTracking()
                .Where(x => x.IsActive)
                .Select(x => new
                {
                    x.Id,
                    x.FullName,
                    x.ContactType,
                    x.Inn,
                    x.LinkedClientId,
                    x.LinkedLegalEntityId,
                    x.Phone,
                    x.Email,
                    x.PhonesJson,
                    x.EmailsJson,
                    x.SyncToPhonebook,
                    x.CreatedAt,
                });
            await foreach (var contact in contacts.AsAsyncEnumerable().WithCancellation(ct))
            {
                // A visible quick contact is not permission to disclose a linked profile.
                var clientVisible = contact.LinkedClientId is int clientId && visibleClients.Contains(clientId);
                var organizationVisible = contact.LinkedLegalEntityId is int legalId && visibleOrganizations.Contains(legalId);
                var kind = NormalizeContactType(contact.ContactType);
                items.Add(new ContactDirectoryItemDto
                {
                    SourceType = "external",
                    Category = "external",
                    SourceId = contact.Id,
                    ContactType = kind,
                    FullName = contact.FullName,
                    Inn = kind == "Organization" ? contact.Inn : null,
                    LinkedClientId = clientVisible ? contact.LinkedClientId : null,
                    LinkedLegalEntityId = organizationVisible ? contact.LinkedLegalEntityId : null,
                    HasFullProfile = clientVisible || organizationVisible,
                    Phones = DeserializeStringList(contact.PhonesJson, contact.Phone),
                    Emails = DeserializeStringList(contact.EmailsJson, contact.Email),
                    IsActive = true,
                    SyncToPhonebook = contact.SyncToPhonebook,
                    CreatedAt = contact.CreatedAt,
                });
            }
        }

        ct.ThrowIfCancellationRequested();
        var names = StringComparer.CurrentCultureIgnoreCase;
        items.Sort((left, right) =>
        {
            var byName = names.Compare(left.FullName, right.FullName);
            if (byName != 0) return byName;
            var bySource = StringComparer.Ordinal.Compare(left.SourceType, right.SourceType);
            return bySource != 0 ? bySource : left.SourceId.CompareTo(right.SourceId);
        });
        return items;
    }
}
