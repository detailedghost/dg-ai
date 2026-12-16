using System.Threading.Channels;
using Dg.Daemon.Log;
using Dg.Daemon.State;

namespace Dg.Daemon.Runtime;

public sealed class DaemonRuntime : IMessagePoster, ITurnPorts
{
    private readonly Channel<IDaemonMessage> _channel = Channel.CreateUnbounded<IDaemonMessage>(
        new UnboundedChannelOptions { SingleReader = true }
    );
    private readonly TurnEngine _engine;
    private readonly IReadOnlyList<IEffectInterpreter> _interpreters;
    private readonly TimeProvider _time;
    private readonly DaemonLogger _logger;
    private readonly FactSources? _sources;

    public DaemonRuntime(
        DaemonState initial,
        Reducer reducer,
        IReadOnlyList<IEffectInterpreter> interpreters,
        TimeProvider time,
        DaemonLogger logger,
        FactSources? sources = null
    )
    {
        ArgumentNullException.ThrowIfNull(initial);
        ArgumentNullException.ThrowIfNull(reducer);
        ArgumentNullException.ThrowIfNull(interpreters);
        ArgumentNullException.ThrowIfNull(time);
        ArgumentNullException.ThrowIfNull(logger);
        _engine = new TurnEngine(initial, reducer, this);
        _interpreters = interpreters;
        _time = time;
        _logger = logger;
        _sources = sources;
    }

    public DaemonState State => _engine.State;

    public void Post(IDaemonMessage message)
    {
        ArgumentNullException.ThrowIfNull(message);
        _channel.Writer.TryWrite(message);
    }

    public void Complete() => _channel.Writer.TryComplete();

    public async Task RunAsync(CancellationToken ct)
    {
        await foreach (var message in _channel.Reader.ReadAllAsync(ct).ConfigureAwait(false))
            _engine.Run(message);
    }

    MessageFacts ITurnPorts.FactsFor(IDaemonMessage message) =>
        MessageFactsTable.For(message, _time.GetUtcNow(), _logger, _sources);

    IDaemonMessage? ITurnPorts.Execute(IDaemonEffect effect)
    {
        foreach (var interpreter in _interpreters)
        {
            if (interpreter.Handles(effect))
                return interpreter.Run(effect, this);
        }
        throw new InvalidOperationException($"no interpreter handles {effect.GetType().Name}");
    }

    void ITurnPorts.Log(DaemonLogLevel level, string text)
    {
        switch (level)
        {
            case DaemonLogLevel.Info:
                _logger.Info(text);
                break;
            case DaemonLogLevel.Warn:
                _logger.Warn(text);
                break;
            default:
                _logger.Error(text);
                break;
        }
    }
}
