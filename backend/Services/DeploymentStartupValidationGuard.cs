using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Configuration;

namespace PayPlanner.Api.Services;

public sealed class DeploymentStartupValidationGuard(RequestDelegate next)
{
    public const string ResponseHeader = "X-PayPlanner-Startup-Validation";

    public static bool IsPending(IConfiguration configuration, string applicationBaseDirectory)
    {
        var installerMarker = Path.Combine(applicationBaseDirectory, "..", ".deploy-validation-pending");
        return File.Exists(installerMarker) || File.Exists(configuration["Deployment:ValidationMarkerPath"]);
    }

    public Task InvokeAsync(HttpContext context)
    {
        context.Response.Headers[ResponseHeader] = "pending";
        context.Response.Headers.CacheControl = "no-store";

        if (HttpMethods.IsGet(context.Request.Method) && context.Request.Path == "/api/health")
        {
            return next(context);
        }

        context.Response.StatusCode = StatusCodes.Status503ServiceUnavailable;
        return Task.CompletedTask;
    }
}
