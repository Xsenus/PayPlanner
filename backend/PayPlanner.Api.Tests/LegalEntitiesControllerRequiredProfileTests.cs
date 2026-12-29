using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class LegalEntitiesControllerTests
{
    private const string ResponsibleField = nameof(LegalEntityRequest.ResponsibleUserId);

    private static async Task<LegalEntitiesController> CreateWithRequirementsAsync(
        PaymentContext db, int userId, bool isAdmin, params string[] fields)
    {
        db.FormFieldRequirements.AddRange(fields.Select(field => new FormFieldRequirement
        {
            Section = "legal-entities",
            FieldKey = field,
            IsRequired = true,
        }));
        await db.SaveChangesAsync();
        return CreateController(db, new NoopLegalEntityEnrichmentService(), userId, isAdmin, new FormRequirementsService(db));
    }

    private static async Task<int> CreateAssignedProfileAsync(PaymentContext db, int editorId, int? responsibleId)
    {
        var id = await CreateLegalEntityAsync(db, "Исходное название", responsibleId);
        var roleId = await db.Users.Where(user => user.Id == editorId).Select(user => user.RoleId).SingleAsync();
        db.SystemSettings.Add(new SystemSetting { Key = "legalEntities.mainCompanyIds", Value = $"[{id}]" });
        db.UserCompanyAccesses.Add(new UserCompanyAccess { UserId = editorId, LegalEntityId = id });
        db.RolePermissions.Add(new RolePermission
        {
            RoleId = roleId,
            Section = RolePermissionCatalog.CompanyProfile,
            CanView = true,
            CanEdit = true,
        });
        await db.SaveChangesAsync();
        return id;
    }

    private static void AssertMissingProfileField(ActionResult? result, string field)
    {
        var bad = Assert.IsType<BadRequestObjectResult>(result);
        var fields = JsonSerializer.SerializeToElement(bad.Value).GetProperty("missingFields").Deserialize<string[]>();
        Assert.Equal(new[] { field }, fields);
    }

    [Fact]
    public async Task RequiredProfile_EditorCannotSupplyAnIgnoredIdToPassValidation()
    {
        await using var db = await CreateContextAsync();
        var editorId = await CreateUserAsync(db);
        var id = await CreateAssignedProfileAsync(db, editorId, null);
        var controller = await CreateWithRequirementsAsync(db, editorId, false, ResponsibleField);
        var request = new LegalEntityRequest
        {
            ShortName = "Не сохранять",
            ResponsibleUserId = editorId,
            ProfileEditVersion = await ReadProfileEditVersionAsync(db, id),
        };
        var auditCount = await db.ObjectAuditEvents.CountAsync();

        var result = await controller.Update(id, request, default);

        AssertMissingProfileField(result.Result, ResponsibleField);
        Assert.Equal(editorId, request.ResponsibleUserId);
        var stored = await db.LegalEntities.AsNoTracking().SingleAsync();
        Assert.Null(stored.ResponsibleUserId);
        Assert.Equal("Исходное название", stored.ShortName);
        Assert.Equal(request.ProfileEditVersion, await ReadProfileEditVersionAsync(db, id));
        Assert.Equal(auditCount, await db.ObjectAuditEvents.CountAsync());
    }

    [Theory]
    [InlineData(true, false)]
    [InlineData(true, true)]
    [InlineData(false, false)]
    [InlineData(false, true)]
    public async Task RequiredProfile_EditorKeepsAssignedIdOrOptionalNull(bool required, bool supplyEditorId)
    {
        await using var db = await CreateContextAsync();
        var editorId = await CreateUserAsync(db);
        int? storedId = required ? await CreateUserAsync(db) : null;
        var id = await CreateAssignedProfileAsync(db, editorId, storedId);
        var controller = await CreateWithRequirementsAsync(db, editorId, false,
            required ? ResponsibleField : nameof(LegalEntityRequest.ShortName));
        int? submittedId = supplyEditorId ? editorId : null;
        var request = new LegalEntityRequest
        {
            ShortName = "Изменённое название",
            ResponsibleUserId = submittedId,
            ProfileEditVersion = await ReadProfileEditVersionAsync(db, id),
        };

        var result = await controller.Update(id, request, default);

        var dto = Assert.IsType<LegalEntityDetailDto>(Assert.IsType<OkObjectResult>(result.Result).Value);
        Assert.Equal(storedId, dto.ResponsibleUserId);
        Assert.Equal(submittedId, request.ResponsibleUserId);
        var stored = await db.LegalEntities.AsNoTracking().SingleAsync();
        Assert.Equal(storedId, stored.ResponsibleUserId);
        Assert.Equal(request.ShortName, stored.ShortName);
    }

    [Fact]
    public async Task RequiredProfile_AdminCanReassignButCannotClearRequiredResponsible()
    {
        await using var db = await CreateContextAsync();
        var adminId = await CreateUserAsync(db, "admin");
        var otherId = await CreateUserAsync(db);
        var id = await CreateLegalEntityAsync(db, "Исходное название", adminId);
        db.SystemSettings.Add(new SystemSetting { Key = "legalEntities.mainCompanyIds", Value = $"[{id}]" });
        await db.SaveChangesAsync();
        var controller = await CreateWithRequirementsAsync(db, adminId, true, ResponsibleField);
        var request = new LegalEntityRequest
        {
            ShortName = "Новое название",
            ProfileEditVersion = await ReadProfileEditVersionAsync(db, id),
        };

        AssertMissingProfileField((await controller.Update(id, request, default)).Result, ResponsibleField);
        Assert.Equal(request.ProfileEditVersion, await ReadProfileEditVersionAsync(db, id));
        Assert.Equal(adminId, (await db.LegalEntities.AsNoTracking().SingleAsync()).ResponsibleUserId);

        request.ResponsibleUserId = otherId;
        var updated = await controller.Update(id, request, default);

        Assert.IsType<OkObjectResult>(updated.Result);
        Assert.Equal(otherId, (await db.LegalEntities.AsNoTracking().SingleAsync()).ResponsibleUserId);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task RequiredProfile_EmployeeCreateUsesCurrentUserDespiteSubmittedValue(bool supplyOtherId)
    {
        await using var db = await CreateContextAsync();
        var employeeId = await CreateUserAsync(db);
        await SetLegalEntityPermissionAsync(db, employeeId, canCreate: true, canEdit: false, canDelete: false);
        var controller = await CreateWithRequirementsAsync(db, employeeId, false, ResponsibleField);
        int? submittedId = supplyOtherId ? await CreateUserAsync(db) : null;
        var request = new LegalEntityRequest { ShortName = "Новая организация", ResponsibleUserId = submittedId };

        var created = await controller.Create(request, default);

        var dto = Assert.IsType<LegalEntityDetailDto>(Assert.IsType<CreatedResult>(created.Result).Value);
        Assert.Equal(employeeId, dto.ResponsibleUserId);
        Assert.Equal(employeeId, (await db.LegalEntities.AsNoTracking().SingleAsync()).ResponsibleUserId);
        Assert.Equal(submittedId, request.ResponsibleUserId);
    }

    [Fact]
    public async Task RequiredProfile_AdminCreateWithoutResponsibleIsRejected()
    {
        await using var db = await CreateContextAsync();
        var adminId = await CreateUserAsync(db, "admin");
        var controller = await CreateWithRequirementsAsync(db, adminId, true, ResponsibleField);
        var auditCount = await db.ObjectAuditEvents.CountAsync();

        var result = await controller.Create(new LegalEntityRequest { ShortName = "Не создавать" }, default);

        AssertMissingProfileField(result.Result, ResponsibleField);
        Assert.Empty(await db.LegalEntities.AsNoTracking().ToListAsync());
        Assert.Equal(auditCount, await db.ObjectAuditEvents.CountAsync());
    }

    [Theory]
    [InlineData(null)]
    [InlineData(nameof(LegalEntityRequest.LogoDataUrl))]
    [InlineData(nameof(LegalEntityRequest.SealDataUrl))]
    [InlineData(nameof(LegalEntityRequest.DirectorSignatureDataUrl))]
    public async Task RequiredProfile_EditorCanOmitStoredImagesButCannotRemoveRequiredImage(string? removeField)
    {
        await using var db = await CreateContextAsync();
        var editorId = await CreateUserAsync(db);
        var id = await CreateAssignedProfileAsync(db, editorId, null);
        var company = await db.LegalEntities.SingleAsync();
        company.LogoDataUrl = CompanyImageTestData.Jpeg;
        company.SealDataUrl = CompanyImageTestData.TransparentPng;
        company.DirectorSignatureDataUrl = CompanyImageTestData.Encode(SkiaSharp.SKEncodedImageFormat.Png, width: 48);
        await db.SaveChangesAsync();
        var controller = await CreateWithRequirementsAsync(db, editorId, false,
            nameof(LegalEntityRequest.LogoDataUrl),
            nameof(LegalEntityRequest.SealDataUrl),
            nameof(LegalEntityRequest.DirectorSignatureDataUrl));
        var request = new LegalEntityRequest
        {
            ShortName = "Изменённое название",
            ProfileEditVersion = await ReadProfileEditVersionAsync(db, id),
            LogoChanged = removeField == nameof(LegalEntityRequest.LogoDataUrl),
            SealChanged = removeField == nameof(LegalEntityRequest.SealDataUrl),
            DirectorSignatureChanged = removeField == nameof(LegalEntityRequest.DirectorSignatureDataUrl),
        };
        var submitted = JsonSerializer.Serialize(request);
        var auditCount = await db.ObjectAuditEvents.CountAsync();

        var result = await controller.Update(id, request, default);

        Assert.Equal(submitted, JsonSerializer.Serialize(request));
        var stored = await db.LegalEntities.AsNoTracking().SingleAsync();
        Assert.Equal(company.LogoDataUrl, stored.LogoDataUrl);
        Assert.Equal(company.SealDataUrl, stored.SealDataUrl);
        Assert.Equal(company.DirectorSignatureDataUrl, stored.DirectorSignatureDataUrl);
        if (removeField is null)
        {
            Assert.IsType<OkObjectResult>(result.Result);
            Assert.Equal(request.ShortName, stored.ShortName);
        }
        else
        {
            AssertMissingProfileField(result.Result, removeField);
            Assert.Equal("Исходное название", stored.ShortName);
            Assert.Equal(request.ProfileEditVersion, await ReadProfileEditVersionAsync(db, id));
            Assert.Equal(auditCount, await db.ObjectAuditEvents.CountAsync());
        }
    }
}
