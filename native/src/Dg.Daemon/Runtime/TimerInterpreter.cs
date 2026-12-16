using Dg.Daemon.State;

namespace Dg.Daemon.Runtime;

public sealed class TimerInterpreter(TimeProvider time) : IEffectInterpreter, IDisposable
{
    private readonly Lock _gate = new();
    private readonly Dictionary<string, Armed> _armed = new(StringComparer.Ordinal);

    public bool Handles(IDaemonEffect effect) => effect is StartTimer or CancelTimer;

    public IDaemonMessage? Run(IDaemonEffect effect, IMessagePoster poster)
    {
        switch (effect)
        {
            case StartTimer start:
                Arm(start, poster);
                break;
            case CancelTimer cancel:
                Disarm(cancel.Key);
                break;
        }
        return null;
    }

    public void Dispose()
    {
        lock (_gate)
        {
            foreach (var armed in _armed.Values)
                armed.Timer?.Dispose();
            _armed.Clear();
        }
    }

    private void Arm(StartTimer start, IMessagePoster poster)
    {
        var armed = new Armed(start.Key, poster, this);
        lock (_gate)
        {
            if (_armed.Remove(start.Key, out var previous))
                previous.Timer?.Dispose();
            _armed[start.Key] = armed;
            armed.Timer = time.CreateTimer(static state => ((Armed)state!).Fire(), armed, start.Due, Timeout.InfiniteTimeSpan);
        }
    }

    private void Disarm(string key)
    {
        lock (_gate)
        {
            if (_armed.Remove(key, out var armed))
                armed.Timer?.Dispose();
        }
    }

    private void Fire(Armed armed)
    {
        lock (_gate)
        {
            if (!_armed.TryGetValue(armed.Key, out var current) || !ReferenceEquals(current, armed))
                return;
            _armed.Remove(armed.Key);
            armed.Poster.Post(new TimerFired(armed.Key));
        }
        armed.Timer?.Dispose();
    }

    private sealed class Armed(string key, IMessagePoster poster, TimerInterpreter owner)
    {
        public string Key => key;

        public IMessagePoster Poster => poster;

        public ITimer? Timer { get; set; }

        public void Fire() => owner.Fire(this);
    }
}
