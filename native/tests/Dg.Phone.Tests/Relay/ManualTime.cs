namespace Dg.Phone.Tests.Relay;

internal sealed class ManualTime(long unixSeconds = ManualTime.Start) : TimeProvider
{
    public const long Start = 1_800_000_000;

    private readonly Lock _gate = new();
    private readonly List<ManualTimer> _timers = [];
    private long _ticks = unixSeconds * TimeSpan.TicksPerSecond;

    public override long TimestampFrequency => TimeSpan.TicksPerSecond;

    public override DateTimeOffset GetUtcNow() =>
        new(_ticks + DateTime.UnixEpoch.Ticks, TimeSpan.Zero);

    public override long GetTimestamp() => Volatile.Read(ref _ticks);

    public override ITimer CreateTimer(
        TimerCallback callback,
        object? state,
        TimeSpan dueTime,
        TimeSpan period
    )
    {
        var timer = new ManualTimer(this, callback, state);
        timer.Change(dueTime, period);
        lock (_gate)
            _timers.Add(timer);
        return timer;
    }

    public IReadOnlyList<TimeSpan> Pending()
    {
        lock (_gate)
        {
            List<TimeSpan> remaining = [];
            foreach (var timer in _timers)
            {
                if (timer.Due is { } due)
                    remaining.Add(TimeSpan.FromTicks(Math.Max(0, due - _ticks)));
            }
            remaining.Sort();
            return remaining;
        }
    }

    public void Advance(TimeSpan by)
    {
        var target = Volatile.Read(ref _ticks) + by.Ticks;
        while (true)
        {
            ManualTimer? next = null;
            lock (_gate)
            {
                foreach (var timer in _timers)
                {
                    if (timer.Due is { } due && due <= target && (next is null || due < next.Due))
                        next = timer;
                }
                if (next is null)
                {
                    Volatile.Write(ref _ticks, target);
                    return;
                }
                Volatile.Write(ref _ticks, Math.Max(_ticks, next.Due!.Value));
            }
            next.Fire();
        }
    }

    public async Task WaitForTimerAsync(TimeSpan remaining)
    {
        for (var attempt = 0; attempt < 5000; attempt++)
        {
            if (Pending().Contains(remaining))
                return;
            await Task.Delay(2, TestContext.Current.CancellationToken);
        }
        throw new TimeoutException(
            $"no timer with {remaining} left; pending: {string.Join(", ", Pending())}"
        );
    }

    public async Task<List<TimeSpan>> DriveAsync(Task task)
    {
        List<TimeSpan> steps = [];
        for (var attempt = 0; attempt < 10_000 && !task.IsCompleted; attempt++)
        {
            var pending = Pending();
            if (pending.Count == 0)
            {
                await Task.WhenAny(task, Task.Delay(1, TestContext.Current.CancellationToken));
                continue;
            }
            steps.Add(pending[0]);
            Advance(pending[0]);
            await Task.Yield();
        }
        await task.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);
        return steps;
    }

    public async Task PollAsync(Task task, TimeSpan step)
    {
        for (var attempt = 0; attempt < 20_000 && !task.IsCompleted; attempt++)
        {
            if (Pending().Contains(step))
                Advance(step);
            else
                await Task.Delay(1, TestContext.Current.CancellationToken);
        }
        await task.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);
    }

    internal long Ticks => Volatile.Read(ref _ticks);

    internal void Forget(ManualTimer timer)
    {
        lock (_gate)
            _timers.Remove(timer);
    }

    internal sealed class ManualTimer(ManualTime owner, TimerCallback callback, object? state)
        : ITimer
    {
        public long? Due { get; private set; }

        private long _period;

        public bool Change(TimeSpan dueTime, TimeSpan period)
        {
            lock (owner._gate)
            {
                Due = dueTime == Timeout.InfiniteTimeSpan ? null : owner._ticks + dueTime.Ticks;
                _period = period == Timeout.InfiniteTimeSpan ? 0 : period.Ticks;
            }
            return true;
        }

        public void Fire()
        {
            lock (owner._gate)
            {
                Due = _period > 0 ? owner._ticks + _period : null;
            }
            callback(state);
        }

        public void Dispose()
        {
            lock (owner._gate)
                Due = null;
            owner.Forget(this);
        }

        public ValueTask DisposeAsync()
        {
            Dispose();
            return ValueTask.CompletedTask;
        }
    }
}
