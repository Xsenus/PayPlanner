using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;

namespace PayPlanner.Api.Services;

public sealed class DeploymentStartupValidationGuard(RequestDelegate next, DeploymentStartupValidationBarrier barrier)
{
    public const string ResponseHeader = "X-PayPlanner-Startup-Validation";

    public Task InvokeAsync(HttpContext context)
    {
        if (!barrier.IsPending)
        {
            return next(context);
        }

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

public sealed class DeploymentStartupValidationBarrier(IConfiguration configuration, string applicationBaseDirectory)
{
    private readonly string _installerMarker = Path.Combine(applicationBaseDirectory, "..", ".deploy-validation-pending");
    private readonly string? _configuredMarker = configuration["Deployment:ValidationMarkerPath"];
    private readonly TaskCompletionSource _opened = new(TaskCreationOptions.RunContinuationsAsynchronously);

    public bool IsPending
    {
        get
        {
            if (_opened.Task.IsCompletedSuccessfully)
            {
                return false;
            }

            if (File.Exists(_installerMarker) || File.Exists(_configuredMarker))
            {
                return true;
            }

            _opened.TrySetResult();
            return false;
        }
    }

    internal void DeferHostedServices(IServiceCollection services, int firstBackgroundService)
    {
        var end = services.Count;
        var previousWorkerStart = Task.CompletedTask;
        for (var index = firstBackgroundService; index < end; index++)
        {
            var descriptor = services[index];
            if (descriptor.ServiceType != typeof(IHostedService) || descriptor.IsKeyedService)
            {
                continue;
            }

            var key = new object();
            // Keep the existing DI registration and its ownership of the worker.
            if (descriptor.ImplementationType is { } implementation)
            {
                services.AddKeyedSingleton(typeof(IHostedService), key, implementation);
            }
            else
            {
                services.AddKeyedSingleton<IHostedService>(key,
                    (provider, _) => (IHostedService)descriptor.ImplementationFactory!(provider));
            }

            // Match the host's original sequential start order after opening the barrier.
            var predecessor = previousWorkerStart;
            var started = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            services[index] = ServiceDescriptor.Singleton<IHostedService>(provider =>
                new DeferredHostedService(provider.GetRequiredKeyedService<IHostedService>(key), this, predecessor, started));
            previousWorkerStart = started.Task;
        }
    }

    private async Task WaitUntilOpenAsync(CancellationToken cancellationToken)
    {
        while (IsPending)
        {
            await Task.WhenAny(_opened.Task, Task.Delay(TimeSpan.FromMilliseconds(200), cancellationToken));
            cancellationToken.ThrowIfCancellationRequested();
        }
    }

    private sealed class DeferredHostedService(
        IHostedService worker,
        DeploymentStartupValidationBarrier barrier,
        Task predecessor,
        TaskCompletionSource started) : BackgroundService
    {
        private readonly object _lifecycleLock = new();
        private Task? _workerStart;
        private bool _stopping;

        protected override async Task ExecuteAsync(CancellationToken stoppingToken)
        {
            await predecessor.WaitAsync(stoppingToken);
            await barrier.WaitUntilOpenAsync(stoppingToken);
            Task workerStart;
            lock (_lifecycleLock)
            {
                if (_stopping || stoppingToken.IsCancellationRequested)
                {
                    return;
                }

                workerStart = _workerStart = StartWorkerAsync(stoppingToken);
            }

            await workerStart;
            started.TrySetResult();
            // The host observes this wrapper's ExecuteTask rather than the keyed worker.
            if (worker is BackgroundService { ExecuteTask: { } execution })
            {
                await execution;
            }
        }

        private async Task StartWorkerAsync(CancellationToken stoppingToken) => await worker.StartAsync(stoppingToken);

        public override async Task StopAsync(CancellationToken cancellationToken)
        {
            Task? workerStart;
            lock (_lifecycleLock)
            {
                workerStart = _stopping ? null : _workerStart;
                _stopping = true;
            }

            var wrapperStop = base.StopAsync(cancellationToken);
            try
            {
                if (workerStart is not null)
                {
                    await workerStart.WaitAsync(cancellationToken).ConfigureAwait(ConfigureAwaitOptions.SuppressThrowing);
                    await worker.StopAsync(cancellationToken);
                }
            }
            finally
            {
                await wrapperStop;
            }
        }
    }
}
