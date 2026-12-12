using System.Reflection;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Abstractions;
using Microsoft.AspNetCore.Mvc.Infrastructure;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.Logging.Abstractions;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Services;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class PublicWorkOrderApprovalControllerTests
{
    [Fact]
    public async Task ManagedAttachmentDownloadWritesExactBytesWithPrivateHeadersAndDisposesStream()
    {
        var bytes = "owned approval file"u8.ToArray();
        using var content = new MemoryStream(bytes, writable: false);
        using var body = new MemoryStream();
        var service = DispatchProxy.Create<IExternalWorkOrderApprovalService, DownloadServiceStub>();
        ((DownloadServiceStub)(object)service).Download = new(content, "work-order.pdf", "application/pdf");
        var context = new DefaultHttpContext();
        context.Request.Method = HttpMethods.Post;
        context.Request.Headers.Range = "bytes=0-2";
        context.Response.Body = body;
        var controller = new PublicWorkOrderApprovalController(service)
        {
            ControllerContext = new() { HttpContext = context },
        };

        var result = Assert.IsType<FileStreamResult>(await controller.DownloadAttachment(
            Guid.NewGuid(),
            Guid.NewGuid(),
            new PublicWorkOrderAttachmentDownloadRequest { GrantToken = "opaque-grant" },
            CancellationToken.None));
        Assert.Same(content, result.FileStream);
        Assert.True(content.CanRead);
        Assert.False(result.EnableRangeProcessing);
        Assert.Equal("work-order.pdf", result.FileDownloadName);

        var executor = new FileStreamResultExecutor(NullLoggerFactory.Instance);
        await executor.ExecuteAsync(new ActionContext(context, new RouteData(), new ActionDescriptor()), result);

        Assert.Equal(StatusCodes.Status200OK, context.Response.StatusCode);
        Assert.Equal("application/pdf", context.Response.ContentType);
        Assert.Contains("work-order.pdf", context.Response.Headers.ContentDisposition.ToString(), StringComparison.Ordinal);
        Assert.Equal(bytes, body.ToArray());
        Assert.False(content.CanRead);
        Assert.Equal("no-store, max-age=0", context.Response.Headers.CacheControl);
        Assert.Equal("no-cache", context.Response.Headers.Pragma);
        Assert.Equal("no-referrer", context.Response.Headers["Referrer-Policy"]);
        Assert.Equal("noindex, nofollow, noarchive", context.Response.Headers["X-Robots-Tag"]);
        Assert.Equal("default-src 'none'; frame-ancestors 'none'; base-uri 'none'", context.Response.Headers["Content-Security-Policy"]);
    }

    public class DownloadServiceStub : DispatchProxy
    {
        public PublicWorkOrderAttachmentDownload Download { get; set; } = null!;

        protected override object? Invoke(MethodInfo? targetMethod, object?[]? args)
            => targetMethod?.Name == nameof(IExternalWorkOrderApprovalService.DownloadAttachmentAsync)
                ? Task.FromResult(Download)
                : throw new NotSupportedException();
    }
}
