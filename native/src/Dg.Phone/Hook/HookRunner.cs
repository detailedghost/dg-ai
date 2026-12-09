using Dg.Phone.Store;

namespace Dg.Phone.Hook;

public sealed class HookRunner : IDisposable
{
    private enum PassKind
    {
        Deliver,
        Stuck,
    }

    private readonly Lock _gate = new();
    private readonly PhoneDb _db;
    private readonly HookTarget _target;
    private readonly IHookCommand _command;
    private readonly TimeProvider _time;
    private readonly string _phoneRoot;
    private bool _inFlight;
    private bool _passAgain;
    private bool _stuckAgain;
    private bool _stopped;
    private ITimer? _retry;
    private Task _current = Task.CompletedTask;

    public HookRunner(
        PhoneDb db,
        HookTarget target,
        IHookCommand command,
        TimeProvider time,
        string phoneRoot
    )
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(target);
        ArgumentNullException.ThrowIfNull(command);
        ArgumentNullException.ThrowIfNull(time);
        ArgumentException.ThrowIfNullOrEmpty(phoneRoot);
        _db = db;
        _target = target;
        _command = command;
        _time = time;
        _phoneRoot = phoneRoot;
    }

    public Task NotifyAsync() => Start(PassKind.Deliver);

    public Task RetryStuckAsync() => Start(PassKind.Stuck);

    public Task SettleAsync()
    {
        lock (_gate)
            return _current;
    }

    public void Stop()
    {
        lock (_gate)
        {
            _stopped = true;
            _retry?.Dispose();
            _retry = null;
        }
    }

    public void Dispose() => Stop();

    private Task Start(PassKind kind)
    {
        lock (_gate)
        {
            if (_stopped)
                return Task.CompletedTask;
            if (kind == PassKind.Deliver && _retry is not null)
            {
                _passAgain = true;
                return _current;
            }
            if (_inFlight)
            {
                if (kind == PassKind.Deliver)
                    _passAgain = true;
                else
                    _stuckAgain = true;
                return _current;
            }
            _inFlight = true;
            _current = kind == PassKind.Deliver ? PassAsync() : StuckPassAsync();
            return _current;
        }
    }

    private void ResumeIfAskedAgain()
    {
        lock (_gate)
        {
            _inFlight = false;
            if (_retry is not null)
                return;
            var again = _passAgain;
            _passAgain = false;
            if (again)
            {
                _ = Start(PassKind.Deliver);
                return;
            }
            var retryAgain = _stuckAgain;
            _stuckAgain = false;
            if (retryAgain)
                _ = Start(PassKind.Stuck);
        }
    }

    private void ArmRetry(long delayMs)
    {
        lock (_gate)
        {
            _retry?.Dispose();
            _retry = _time.CreateTimer(
                static state => ((HookRunner)state!).FireRetry(),
                this,
                TimeSpan.FromMilliseconds(delayMs),
                Timeout.InfiniteTimeSpan
            );
        }
    }

    private void FireRetry()
    {
        lock (_gate)
        {
            _retry?.Dispose();
            _retry = null;
            _passAgain = false;
            _ = Start(PassKind.Deliver);
        }
    }

    private async Task PassAsync()
    {
        try
        {
            while (true)
            {
                var row = _db.NextDeliverable(OnMessageRetry.MaxAttempts);
                if (row is null)
                    return;
                if (await DeliverOnceAsync(row))
                {
                    _db.MarkRead([row.Id]);
                    continue;
                }
                var attempts = _db.BumpAttempts(row.Id);
                if (attempts >= OnMessageRetry.MaxAttempts)
                    continue;
                lock (_gate)
                {
                    if (_stopped)
                        return;
                    ArmRetry(OnMessageRetry.DelayMs(attempts - 1));
                }
                return;
            }
        }
        finally
        {
            ResumeIfAskedAgain();
        }
    }

    private async Task StuckPassAsync()
    {
        try
        {
            foreach (var row in _db.StuckMessages(OnMessageRetry.MaxAttempts))
            {
                if (await DeliverOnceAsync(row))
                    _db.MarkRead([row.Id]);
                else
                    _db.BumpAttempts(row.Id);
            }
        }
        finally
        {
            ResumeIfAskedAgain();
        }
    }

    private async ValueTask<bool> DeliverOnceAsync(MessageRow row)
    {
        try
        {
            return await _command.RunAsync(_target, OnMessagePayload.Build(_db, row, _phoneRoot));
        }
        catch (Exception)
        {
            return false;
        }
    }
}
