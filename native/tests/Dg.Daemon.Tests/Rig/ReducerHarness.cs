namespace Dg.Daemon.Tests.Rig;

public sealed class ReducerHarness : ITurnPorts
{
    private readonly List<IDaemonEffect> _effects = [];
    private readonly List<IDaemonMessage> _posted = [];
    private readonly List<string> _log = [];
    private readonly IReadOnlyList<IEffectInterpreter> _interpreters;
    private readonly TurnEngine _engine;
    private readonly Poster _poster;

    public ReducerHarness(
        DaemonState initial,
        Reducer? reducer = null,
        MessageFacts? facts = null,
        IReadOnlyList<IEffectInterpreter>? interpreters = null
    )
    {
        Facts = facts ?? new MessageFacts(TestStates.Epoch);
        _interpreters = interpreters ?? [];
        _poster = new Poster(_posted);
        _engine = new TurnEngine(initial, reducer ?? RootReducer.Reduce, this);
    }

    public MessageFacts Facts { get; set; }

    public DaemonState State => _engine.State;

    public IReadOnlyList<IDaemonEffect> Effects => _effects;

    public IReadOnlyList<IDaemonMessage> Posted => _posted;

    public IReadOnlyList<string> Log => _log;

    public void Send(IDaemonMessage message) => _engine.Run(message);

    MessageFacts ITurnPorts.FactsFor(IDaemonMessage message) => Facts;

    void ITurnPorts.Observe(IDaemonEffect effect) => _effects.Add(effect);

    IDaemonMessage? ITurnPorts.Execute(IDaemonEffect effect)
    {
        foreach (var interpreter in _interpreters)
        {
            if (interpreter.Handles(effect))
                return interpreter.Run(effect, _poster);
        }
        return null;
    }

    void ITurnPorts.Log(DaemonLogLevel level, string text) => _log.Add($"{level}: {text}");

    private sealed class Poster(List<IDaemonMessage> sink) : IMessagePoster
    {
        public void Post(IDaemonMessage message) => sink.Add(message);
    }
}
