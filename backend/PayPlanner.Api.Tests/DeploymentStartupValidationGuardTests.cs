using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using PayPlanner.Api.Services;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class DeploymentStartupValidationGuardTests
{
    [Theory]
    [InlineData("GET", "/api/health", 200)]
    [InlineData("POST", "/api/health", 503)]
    [InlineData("GET", "/api/invoices", 503)]
    [InlineData("POST", "/api/invoices", 503)]
    [InlineData("GET", "/hubs/notifications", 503)]
    public async Task ValidationInstanceAcceptsOnlyHealthChecks(string method, string path, int expectedStatus)
    {
        using var markers = new ValidationMarkers();
        File.WriteAllText(markers.Installer, "installer");
        var guard = CreateGuard(markers.Barrier);
        var context = await InvokeAsync(guard, method, path);

        Assert.Equal(expectedStatus, context.Response.StatusCode);
        Assert.Equal(expectedStatus == 200, context.Items.ContainsKey("passed"));
        Assert.Equal("pending", context.Response.Headers[DeploymentStartupValidationGuard.ResponseHeader].ToString());
        Assert.Equal("no-store", context.Response.Headers.CacheControl.ToString());
    }

    [Theory]
    [InlineData(false, false, false)]
    [InlineData(false, true, true)]
    [InlineData(true, false, true)]
    [InlineData(true, true, true)]
    public void InstallerAndConfiguredMarkersIndependentlyActivateTheGuard(
        bool installerMarkerPresent, bool configuredMarkerPresent, bool expected)
    {
        using var markers = new ValidationMarkers();
        if (installerMarkerPresent)
        {
            File.WriteAllText(markers.Installer, "installer");
        }

        if (configuredMarkerPresent)
        {
            File.WriteAllText(markers.Configured, "configured");
        }

        Assert.Equal(expected, markers.Barrier.IsPending);
    }

    [Fact]
    public async Task HostStartsAndResumesItsRegisteredWorkersAndRequestsAfterBothMarkersAreRemoved()
    {
        using var markers = new ValidationMarkers();
        File.WriteAllText(markers.Installer, "installer");
        File.WriteAllText(markers.Configured, "configured");
        var worker = new WorkerProbe
        {
            StartRelease = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously),
        };
        using var host = CreateHost(markers.Barrier, worker);
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        var guard = CreateGuard(markers.Barrier);

        await host.StartAsync(timeout.Token);
        Assert.True(host.Services.GetRequiredService<HostStartProbe>().Started);
        Assert.Same(worker, host.Services.GetRequiredService<WorkerProbe>());
        Assert.Equal(0, worker.StartCount);
        var typeRegisteredWorker = host.Services.GetRequiredService<TypeRegisteredWorkerSignal>();
        Assert.False(typeRegisteredWorker.Running.Task.IsCompleted);

        File.Delete(markers.Configured);
        var restricted = await InvokeAsync(guard, "POST", "/api/invoices");
        Assert.Equal(StatusCodes.Status503ServiceUnavailable, restricted.Response.StatusCode);
        Assert.Equal(0, worker.StartCount);

        File.Delete(markers.Installer);
        var probes = await Task.WhenAll(Enumerable.Range(0, 8).Select(_ =>
            Task.Run(() => InvokeAsync(guard, "GET", "/api/health"), timeout.Token)));
        Assert.All(probes, probe => Assert.False(probe.Response.Headers.ContainsKey(DeploymentStartupValidationGuard.ResponseHeader)));
        await worker.StartCalled.Task.WaitAsync(timeout.Token);
        Assert.False(typeRegisteredWorker.Running.Task.IsCompleted);
        worker.StartRelease.SetResult();
        await worker.Running.Task.WaitAsync(timeout.Token);
        await typeRegisteredWorker.Running.Task.WaitAsync(timeout.Token);

        // A completed startup barrier does not watch the filesystem during ordinary requests.
        File.WriteAllText(markers.Installer, "separate deployment");
        var resumed = await InvokeAsync(guard, "POST", "/api/invoices");
        var health = await InvokeAsync(guard, "GET", "/api/health");

        Assert.True(resumed.Items.ContainsKey("passed"));
        Assert.False(health.Response.Headers.ContainsKey(DeploymentStartupValidationGuard.ResponseHeader));
        Assert.Equal(1, worker.StartCount);
        await host.StopAsync(timeout.Token);
        Assert.Equal(1, worker.StopCount);
    }

    [Fact]
    public async Task StoppingWhileWaitingNeverStartsTheWorkerAfterTheMarkerIsRemoved()
    {
        using var markers = new ValidationMarkers();
        File.WriteAllText(markers.Installer, "installer");
        var worker = new WorkerProbe();
        using var host = CreateHost(markers.Barrier, worker);
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(10));

        await host.StartAsync(timeout.Token);
        await host.StopAsync(timeout.Token);
        File.Delete(markers.Installer);

        Assert.Equal(0, worker.StartCount);
        Assert.Equal(0, worker.StopCount);
        Assert.False(worker.Running.Task.IsCompleted);
    }

    [Fact]
    public async Task MarkerRemovedBeforeHostStartsDoesNotDelayWorkerActivation()
    {
        using var markers = new ValidationMarkers();
        File.WriteAllText(markers.Installer, "installer");
        var worker = new WorkerProbe();
        using var host = CreateHost(markers.Barrier, worker);
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(10));

        File.Delete(markers.Installer);
        await host.StartAsync(timeout.Token);
        await worker.Running.Task.WaitAsync(timeout.Token);
        await host.StopAsync(timeout.Token);

        Assert.Equal(1, worker.StartCount);
        Assert.Equal(1, worker.StopCount);
    }

    [Fact]
    public async Task BackgroundExecutionFaultReachesTheHostAfterDeferredStart()
    {
        using var markers = new ValidationMarkers();
        File.WriteAllText(markers.Installer, "installer");
        var worker = new WorkerProbe();
        using var host = CreateHost(markers.Barrier, worker);
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        var stopping = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        using var registration = host.Services.GetRequiredService<IHostApplicationLifetime>().ApplicationStopping
            .Register(() => stopping.TrySetResult());

        await host.StartAsync(timeout.Token);
        File.Delete(markers.Installer);
        await worker.Running.Task.WaitAsync(timeout.Token);

        worker.Completion.SetException(new InvalidOperationException("Synthetic worker failure."));
        await stopping.Task.WaitAsync(timeout.Token);
        await host.StopAsync(timeout.Token);

        Assert.Equal(1, worker.StartCount);
        Assert.Equal(1, worker.StopCount);
    }

    private static IHost CreateHost(DeploymentStartupValidationBarrier barrier, WorkerProbe worker) =>
        new HostBuilder()
            .ConfigureServices(services =>
            {
                services.Configure<HostOptions>(options =>
                    options.BackgroundServiceExceptionBehavior = BackgroundServiceExceptionBehavior.StopHost);
                services.AddSingleton(worker);
                services.AddSingleton<TypeRegisteredWorkerSignal>();
                var firstBackgroundService = services.Count;
                services.AddHostedService(provider => provider.GetRequiredService<WorkerProbe>());
                services.AddHostedService<TypeRegisteredWorker>();
                barrier.DeferHostedServices(services, firstBackgroundService);
                services.AddSingleton<HostStartProbe>();
                services.AddHostedService(provider => provider.GetRequiredService<HostStartProbe>());
            })
            .Build();

    private static DeploymentStartupValidationGuard CreateGuard(DeploymentStartupValidationBarrier barrier) =>
        new(context =>
        {
            context.Items["passed"] = true;
            return Task.CompletedTask;
        }, barrier);

    private static async Task<DefaultHttpContext> InvokeAsync(DeploymentStartupValidationGuard guard, string method, string path)
    {
        var context = new DefaultHttpContext();
        context.Request.Method = method;
        context.Request.Path = path;
        await guard.InvokeAsync(context);
        return context;
    }

    private sealed class ValidationMarkers : IDisposable
    {
        private readonly string _root = Directory.CreateTempSubdirectory("pp-startup-validation-").FullName;

        public ValidationMarkers()
        {
            Installer = Path.Combine(_root, ".deploy-validation-pending");
            Configured = Path.Combine(_root, "configured-marker");
            var backend = Directory.CreateDirectory(Path.Combine(_root, "backend")).FullName;
            var configuration = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["Deployment:ValidationMarkerPath"] = Configured,
            }).Build();
            Barrier = new DeploymentStartupValidationBarrier(configuration, backend);
        }

        public string Installer { get; }
        public string Configured { get; }
        public DeploymentStartupValidationBarrier Barrier { get; }

        public void Dispose()
        {
            File.Delete(Installer);
            File.Delete(Configured);
            Directory.Delete(Path.Combine(_root, "backend"));
            Directory.Delete(_root);
        }
    }

    private sealed class HostStartProbe : IHostedService
    {
        public bool Started { get; private set; }

        public Task StartAsync(CancellationToken cancellationToken)
        {
            Started = true;
            return Task.CompletedTask;
        }

        public Task StopAsync(CancellationToken cancellationToken) => Task.CompletedTask;
    }

    private sealed class TypeRegisteredWorkerSignal
    {
        public TaskCompletionSource Running { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
    }

    private sealed class TypeRegisteredWorker(TypeRegisteredWorkerSignal signal) : BackgroundService
    {
        protected override Task ExecuteAsync(CancellationToken stoppingToken)
        {
            signal.Running.TrySetResult();
            return Task.Delay(Timeout.InfiniteTimeSpan, stoppingToken);
        }
    }

    private sealed class WorkerProbe : BackgroundService
    {
        public int StartCount { get; private set; }
        public int StopCount { get; private set; }
        public TaskCompletionSource? StartRelease { get; init; }
        public TaskCompletionSource StartCalled { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource Running { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource Completion { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public override async Task StartAsync(CancellationToken cancellationToken)
        {
            StartCount++;
            StartCalled.TrySetResult();
            if (StartRelease is { } release)
            {
                await release.Task.WaitAsync(cancellationToken);
            }

            await base.StartAsync(cancellationToken);
        }

        public override Task StopAsync(CancellationToken cancellationToken)
        {
            StopCount++;
            return base.StopAsync(cancellationToken);
        }

        protected override Task ExecuteAsync(CancellationToken stoppingToken)
        {
            Running.TrySetResult();
            return Completion.Task.WaitAsync(stoppingToken);
        }
    }
}
