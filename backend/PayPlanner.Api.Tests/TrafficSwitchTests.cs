using PayPlanner.Deployment;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class TrafficSwitchTests
{
    private static readonly Uri Blue = new("http://127.0.0.1:8001");
    private static readonly Uri Green = new("http://127.0.0.1:8002");
    private static Task Healthy(Uri _, CancellationToken ct) => Task.CompletedTask;

    [Theory]
    [InlineData("http://0.0.0.0:8080")]
    [InlineData("http://localhost:8080")]
    [InlineData("http://127.0.0.1:8080/api")]
    [InlineData("http://user@127.0.0.1:8080")]
    public void RejectOtherOrigins(string url)
        => Assert.Throws<ArgumentException>(() => new TrafficSwitch(new Uri(url), 1));

    [Fact]
    public async Task CancelledDrainKeepsBlueAndHonorsQueueCapacityAndCancellation()
    {
        using var timer = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(timer.Token);
        using var disconnect = CancellationTokenSource.CreateLinkedTokenSource(timer.Token);
        var gate = new TrafficSwitch(Blue, 1);
        var initial = gate.Current;
        var sent = new List<TrafficSwitch.Slot>();
        Task Send(TrafficSwitch.Slot slot, CancellationToken ct) { sent.Add(slot); return Task.CompletedTask; }
        var held = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var old = gate.DispatchAsync((_, ct) => held.Task.WaitAsync(ct), timer.Token);
        var move = gate.SwitchAsync(initial, Green, Healthy, stop.Token);
        Assert.True(gate.IsDraining);
        var abandoned = gate.DispatchAsync(Send, disconnect.Token);
        await Assert.ThrowsAsync<InvalidOperationException>(() => gate.DispatchAsync(Send, timer.Token));
        await Assert.ThrowsAsync<InvalidOperationException>(() => gate.SwitchAsync(initial, Green, Healthy, timer.Token));
        disconnect.Cancel();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => abandoned);
        var accepted = gate.DispatchAsync(Send, timer.Token);
        Assert.Equal(1, gate.Waiting);
        stop.Cancel();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => move);
        await accepted;
        held.SetResult();
        await old;
        Assert.False(gate.IsDraining);
        Assert.Equal(0, gate.Waiting);
        Assert.Equal(initial, Assert.Single(sent));
        Assert.Equal(initial, gate.Current);
    }

    [Fact]
    public async Task FailedFinalProbeNeverRoutesToCandidateOrRetriesAnUncertainWrite()
    {
        using var timer = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        var gate = new TrafficSwitch(Blue, 1);
        var final = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var attempts = 0;
        var probes = 0;
        var move = gate.SwitchAsync(gate.Current, Green,
            (_, _) => ++probes == 1 ? Task.CompletedTask : final.Task, timer.Token);
        var write = gate.DispatchAsync((slot, _) =>
        {
            Assert.Equal(Blue, slot.Endpoint);
            attempts++;
            throw new HttpRequestException();
        }, timer.Token);
        Assert.Equal(1, gate.Waiting);
        final.SetException(new IOException());
        await Assert.ThrowsAsync<IOException>(() => move);
        await Assert.ThrowsAsync<HttpRequestException>(() => write);
        Assert.Equal(1, attempts);
        Assert.Equal(0, gate.Current.Generation);
        Assert.False(gate.IsDraining);
    }

    [Fact]
    public async Task AStalledFinalProbeCannotCaptureQueuedRequestsAfterCancellation()
    {
        using var timer = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(timer.Token);
        var gate = new TrafficSwitch(Blue, 1);
        var final = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var probes = 0;
        var move = gate.SwitchAsync(gate.Current, Green,
            (_, _) => ++probes == 1 ? Task.CompletedTask : final.Task, stop.Token);
        TrafficSwitch.Slot? admitted = null;
        var queued = gate.DispatchAsync((slot, _) => { admitted = slot; return Task.CompletedTask; }, timer.Token);
        Assert.Equal(1, gate.Waiting);
        stop.Cancel();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => move.WaitAsync(timer.Token));
        await queued;
        final.SetResult();
        Assert.Equal(Blue, gate.Current.Endpoint);
        Assert.Equal(gate.Current, admitted);
    }

    [Fact]
    public async Task RollbackInvalidatesEvenTheOriginalSlot()
    {
        var gate = new TrafficSwitch(Blue, 1);
        var initial = gate.Current;
        var green = await gate.SwitchAsync(initial, Green, Healthy, CancellationToken.None);
        await gate.SwitchAsync(green, Blue, Healthy, CancellationToken.None);
        await Assert.ThrowsAsync<InvalidOperationException>(() => gate.SwitchAsync(initial, Green,
            (_, _) => throw new IOException(), CancellationToken.None));
        Assert.Equal(new TrafficSwitch.Slot(2, Blue), gate.Current);
    }
}
