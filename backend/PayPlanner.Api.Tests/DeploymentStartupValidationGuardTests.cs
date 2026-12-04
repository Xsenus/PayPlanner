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

    [Fact]
    public async Task OnlyAnExistingValidationMarkerActivatesTheGuard()
    {
        var path = Path.Combine(Path.GetTempPath(), $"pp-startup-validation-{Guid.NewGuid():N}");
        var configuration = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["Deployment:ValidationMarkerPath"] = path
        }).Build();

        try
        {
            Assert.False(DeploymentStartupValidationGuard.IsPending(configuration));
            await File.WriteAllTextAsync(path, "test\n");
            Assert.True(DeploymentStartupValidationGuard.IsPending(configuration));
        }
        finally
        {
            File.Delete(path);
        }
    }
}
