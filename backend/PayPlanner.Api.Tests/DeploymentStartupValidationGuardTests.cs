using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Configuration;
using PayPlanner.Api.Services;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class DeploymentStartupValidationGuardTests
{
    [Theory]
    [InlineData("GET", "/api/health", 200, true)]
    [InlineData("POST", "/api/health", 503, false)]
    [InlineData("GET", "/api/invoices", 503, false)]
    [InlineData("POST", "/api/invoices", 503, false)]
    [InlineData("GET", "/hubs/notifications", 503, false)]
    public async Task ValidationInstanceAcceptsOnlyHealthChecks(string method, string path, int status,
        bool expectedHandlerInvocation)
    {
        var called = false;
        var guard = new DeploymentStartupValidationGuard(_ =>
        {
            called = true;
            return Task.CompletedTask;
        });
        var context = new DefaultHttpContext();
        context.Request.Method = method;
        context.Request.Path = path;

        await guard.InvokeAsync(context);

        Assert.Equal(status, context.Response.StatusCode);
        Assert.Equal(expectedHandlerInvocation, called);
        Assert.Equal("pending", context.Response.Headers[DeploymentStartupValidationGuard.ResponseHeader].ToString());
        Assert.Equal("no-store", context.Response.Headers.CacheControl.ToString());
    }

    [Theory]
    [InlineData(false, false, false)]
    [InlineData(false, true, true)]
    [InlineData(true, false, true)]
    [InlineData(true, true, true)]
    public async Task InstallerAndConfiguredMarkersIndependentlyActivateTheGuard(
        bool installerMarkerPresent, bool configuredMarkerPresent, bool expected)
    {
        var temp = Directory.CreateTempSubdirectory("pp-startup-validation-").FullName;
        var backendPath = Directory.CreateDirectory(Path.Combine(temp, "backend")).FullName;
        var installerMarker = Path.Combine(temp, ".deploy-validation-pending");
        var configuredMarker = Path.Combine(temp, "configured-marker");
        var configuration = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["Deployment:ValidationMarkerPath"] = configuredMarker
        }).Build();

        try
        {
            if (installerMarkerPresent)
            {
                await File.WriteAllTextAsync(installerMarker, "installer");
            }

            if (configuredMarkerPresent)
            {
                await File.WriteAllTextAsync(configuredMarker, "configured");
            }

            Assert.Equal(expected, DeploymentStartupValidationGuard.IsPending(configuration, backendPath));
        }
        finally
        {
            File.Delete(installerMarker);
            File.Delete(configuredMarker);
            Directory.Delete(backendPath);
            Directory.Delete(temp);
        }
    }
}
