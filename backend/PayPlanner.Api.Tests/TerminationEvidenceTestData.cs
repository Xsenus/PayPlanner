using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;

namespace PayPlanner.Api.Tests;

internal sealed class TerminationEvidenceTestData : ICaseDocumentStorage
{
    internal static readonly ICaseDocumentStorage Storage = new TerminationEvidenceTestData();

    internal static async Task EnableCaseAccessAsync(PaymentContext db, int actorId)
    {
        var actor = await db.Users.Include(user => user.Role).ThenInclude(role => role!.Permissions)
            .SingleOrDefaultAsync(user => user.Id == actorId);
        if (actor is null)
        {
            var admin = await db.Roles.FirstOrDefaultAsync(role => role.Name == "admin")
                ?? new Role { Name = "admin", Description = "Synthetic admin" };
            db.Users.Add(new User
            {
                Id = actorId,
                Role = admin,
                FullName = "Synthetic actor",
                Email = $"termination-{actorId}@example.test",
                PasswordHash = "test",
                IsActive = true,
                IsApproved = true,
            });
        }
        else if (actor.Role is { Name: not "admin" } role)
        {
            var cases = role.Permissions.SingleOrDefault(permission => permission.Section == RolePermissionCatalog.Cases);
            if (cases is null)
            {
                cases = new RolePermission { Section = RolePermissionCatalog.Cases };
                role.Permissions.Add(cases);
            }
            cases.CanView = true;
            cases.CanEdit = true;
            cases.ViewScope = DataVisibilityScope.All;
        }
        await db.SaveChangesAsync();
    }

    internal static async Task<ClientCaseDocument> AddDocumentAsync(PaymentContext db, int contractId, bool available = true)
    {
        var document = new ClientCaseDocument
        {
            ClientCase = new ClientCase
            {
                Title = "Synthetic termination case",
                Client = new Client { Name = "Synthetic case owner", IsActive = true },
                ClientCaseContracts = { new ClientCaseContract { ContractId = contractId } },
            },
            DocumentType = "Письменное подтверждение расторжения",
            Status = "Получен",
            OriginalFileName = "confirmation.pdf",
            StoredFileName = "confirmation.pdf",
            StoragePath = available ? "synthetic/present.pdf" : "synthetic/missing.pdf",
            DocumentKey = $"manual:{Guid.NewGuid():N}",
            ContentType = "application/pdf",
            Version = 2,
            SizeBytes = 100,
        };
        db.Add(document);
        await db.SaveChangesAsync();
        return document;
    }

    public bool Exists(string storagePath) => storagePath == "synthetic/present.pdf";
    public string BuildRelativePath(int caseId, string storedFileName) => throw new NotSupportedException();
    public string ResolvePath(string storagePath) => throw new NotSupportedException();
    public Task SaveAsync(string storagePath, Stream content, CancellationToken cancellationToken) => throw new NotSupportedException();
    public Task SaveAsync(string storagePath, byte[] content, CancellationToken cancellationToken) => throw new NotSupportedException();
    public void DeleteIfExists(string storagePath) => throw new NotSupportedException();
}
