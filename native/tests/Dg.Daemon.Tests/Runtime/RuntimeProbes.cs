using Dg.Daemon.Log;

namespace Dg.Daemon.Tests.Runtime;

internal sealed record Step(string Name) : IDaemonMessage;

internal sealed record StepResult(string Name) : IDaemonMessage;

internal sealed record Boom(string Name) : IDaemonMessage;

internal sealed record Mark(string Name) : IDaemonEffect;

internal sealed record Call(string Name) : IDaemonEffect;

internal sealed class RuntimeProbe : IDisposable
{
    private readonly List<string> _seen = [];
    private readonly Lock _gate = new();

    public RuntimeProbe()
    {
        Root = Directory.CreateTempSubdirectory("dg-daemon-runtime-").FullName;
        Logger = new DaemonLogger(Path.Combine(Root, "log"), Time);
    }

    public string Root { get; }

    public ManualTimeProvider Time { get; } = new(TestStates.Epoch);

    public DaemonLogger Logger { get; }

    public IReadOnlyList<string> Seen
    {
        get
        {
            lock (_gate)
                return [.. _seen];
        }
    }

    public void Note(string text)
    {
        lock (_gate)
            _seen.Add(text);
    }

    public ReduceResult Reduce(DaemonState state, IDaemonMessage message, MessageFacts facts)
    {
        Note($"reduce:{message switch { Step s => s.Name, StepResult r => r.Name, Boom b => b.Name, _ => message.GetType().Name }}");
        var next = state with { Identity = state.Identity with { Port = state.Identity.Port + 1 } };
        return message switch
        {
            Step { Name: "parent" } => new ReduceResult(next, [new Mark("a"), new Call("sync"), new Mark("b")]),
            Step { Name: "raiser" } => new ReduceResult(
                next,
                [new Mark("a"), new Raise(new Step("child")), new Mark("b")]
            ),
            Step { Name: "child" } => new ReduceResult(next, [new Mark("c")]),
            Step s => new ReduceResult(next, [new Mark(s.Name)]),
            StepResult r => new ReduceResult(next, [new Mark($"result:{r.Name}")]),
            Boom b => throw new InvalidOperationException($"boom {b.Name}"),
            _ => new ReduceResult(next, []),
        };
    }

    public string LogText()
    {
        Logger.FlushAsync().GetAwaiter().GetResult();
        var dir = Path.Combine(Root, "log");
        return string.Concat(Directory.GetFiles(dir).Select(File.ReadAllText));
    }

    public void Dispose()
    {
        Logger.FlushAsync().GetAwaiter().GetResult();
        Directory.Delete(Root, recursive: true);
    }
}

internal sealed class ProbeInterpreter(RuntimeProbe probe) : IEffectInterpreter
{
    public bool Handles(IDaemonEffect effect) => effect is Mark or Call;

    public IDaemonMessage? Run(IDaemonEffect effect, IMessagePoster poster)
    {
        switch (effect)
        {
            case Mark mark:
                probe.Note($"effect:{mark.Name}");
                return null;
            case Call call:
                probe.Note($"effect:{call.Name}");
                return new StepResult(call.Name);
            default:
                return null;
        }
    }
}
