namespace PayPlanner.Deployment;

/// <summary>Process-local admission for two prepared HTTP slots. The caller must
/// fence independent writers (jobs, long-lived transports) before cutover.</summary>
public sealed class TrafficSwitch
{
    public sealed record Slot(long Generation, Uri Endpoint);
    private readonly object _sync = new();
    private readonly int _capacity;
    private TaskCompletionSource? _resume;
    private TaskCompletionSource? _drained;
    private int _inFlight;
    private int _waiting;
    private Slot _current;

    public TrafficSwitch(Uri initial, int queueCapacity)
    {
        RequireLoopback(initial);
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(queueCapacity);
        _capacity = queueCapacity;
        _current = new(0, initial);
    }

    public Slot Current { get { lock (_sync) return _current; } }
    public int Waiting { get { lock (_sync) return _waiting; } }
    public bool IsDraining { get { lock (_sync) return _resume is not null; } }

    private static void RequireLoopback(Uri endpoint)
    {
        if (!endpoint.IsAbsoluteUri || endpoint.Scheme != "http" || endpoint.Host != "127.0.0.1"
            || endpoint.Port <= 0 || endpoint.UserInfo.Length != 0 || endpoint.PathAndQuery != "/" || endpoint.Fragment.Length != 0)
            throw new ArgumentException("A private loopback HTTP origin is required.", nameof(endpoint));
    }

    // Admit exactly once. Never replay a write when a caller disconnects or a slot fails.
    public async Task DispatchAsync(Func<Slot, CancellationToken, Task> send, CancellationToken cancellationToken)
    {
        Slot slot;
        while (true)
        {
            Task wait;
            lock (_sync)
            {
                cancellationToken.ThrowIfCancellationRequested();
                if (_resume is null)
                {
                    _inFlight++;
                    slot = _current;
                    break;
                }
                if (_waiting >= _capacity) throw new InvalidOperationException("Handover queue is full.");
                _waiting++;
                wait = _resume.Task;
            }
            try { await wait.WaitAsync(cancellationToken); }
            finally { lock (_sync) _waiting--; }
        }

        try { await send(slot, cancellationToken); }
        finally
        {
            lock (_sync)
            {
                if (--_inFlight == 0) _drained?.TrySetResult();
            }
        }
    }

    // Probe before queuing callers, then again after the last accepted request
    // completes. The probe must not change routing or start background workers.
    public async Task<Slot> SwitchAsync(Slot expected, Uri candidate,
        Func<Uri, CancellationToken, Task> verify, CancellationToken cancellationToken)
    {
        RequireLoopback(candidate);
        if (candidate == expected.Endpoint) throw new ArgumentException("Two distinct slots are required.", nameof(candidate));
        cancellationToken.ThrowIfCancellationRequested();
        lock (_sync)
            if (expected != _current || _resume is not null)
                throw new InvalidOperationException("Stale revision or concurrent handover.");
        await verify(candidate, cancellationToken).WaitAsync(cancellationToken);
        var resume = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        Task drain;
        lock (_sync)
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (expected != _current || _resume is not null)
                throw new InvalidOperationException("Stale revision or concurrent handover.");
            _resume = resume;
            _drained = new(TaskCreationOptions.RunContinuationsAsynchronously);
            drain = _inFlight == 0 ? Task.CompletedTask : _drained.Task;
        }

        try
        {
            await drain.WaitAsync(cancellationToken);
            await verify(candidate, cancellationToken).WaitAsync(cancellationToken);
            lock (_sync)
            {
                cancellationToken.ThrowIfCancellationRequested();
                return _current = new(checked(expected.Generation + 1), candidate);
            }
        }
        finally
        {
            lock (_sync)
            {
                _drained = null;
                _resume = null;
                resume.TrySetResult();
            }
        }
    }
}
