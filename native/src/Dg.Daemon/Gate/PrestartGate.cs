using Dg.Core.Abstractions;
using Dg.Core.Files;
using Dg.Core.Paths;
using Dg.Core.Redact;
using Dg.Daemon.Errors;

namespace Dg.Daemon.Gate;

public sealed record PrestartContext(
    DgPaths Paths,
    IReadOnlyDictionary<string, string?> Env,
    ICoreRunner? Runner,
    TimeProvider Time
)
{
    public string? ActiveDaemonPath { get; init; }
}

public sealed record PrestartResult(int? Exit, IReadOnlyList<string> Warnings)
{
    public static PrestartResult Proceed { get; } = new((int?)null, []);

    public static PrestartResult Stop(int exit) => new(exit, []);
}

public static class PrestartGate
{
    private static readonly string[] OneShotArgv = ["daemon", "__prestart"];

    public static async ValueTask<PrestartResult> RunAsync(PrestartContext context, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(context);
        var seams = new GatherSeams { Env = context.Env, ActiveDaemonPath = context.ActiveDaemonPath };
        if (!PrestartCheck.Evaluate(await PrestartFactsGatherer.GatherAsync(context.Paths, seams, ct).ConfigureAwait(false)).RunOneShot)
            return PrestartResult.Proceed;
        if (context.Runner is null)
            return PrestartResult.Stop(ExitCodes.NotNative);
        try
        {
            return await PrestartLock
                .WithAsync(context.Paths, () => OneShotAsync(context, context.Runner, seams, ct), context.Time, ct)
                .ConfigureAwait(false);
        }
        catch (InstallLockHeldException held)
        {
            var again = await PrestartFactsGatherer.GatherAsync(context.Paths, seams, ct).ConfigureAwait(false);
            var required = PrestartCheck.Evaluate(again).Reasons & ~PrestartReason.DgDbNotLive;
            return required != PrestartReason.None ? throw new DaemonCliException(held.Message) : PrestartResult.Proceed;
        }
    }

    private static async ValueTask<PrestartResult> OneShotAsync(PrestartContext context, ICoreRunner runner, GatherSeams seams, CancellationToken ct)
    {
        var facts = await PrestartFactsGatherer.GatherAsync(context.Paths, seams, ct).ConfigureAwait(false);
        if (!PrestartCheck.Evaluate(facts).RunOneShot)
            return PrestartResult.Proceed;
        var exit = ExitCodes.FromChild(runner.Run(OneShotArgv));
        if (exit != 0)
            return PrestartResult.Stop(exit);
        var after = await PrestartFactsGatherer.GatherAsync(context.Paths, seams, ct).ConfigureAwait(false);
        var (failure, warnings) = PrestartVerdict.Evaluate(after);
        if (failure is not null)
            throw new DaemonCliException(failure);
        var lines = new List<string>(warnings.Count);
        foreach (var warning in warnings)
            lines.Add(Redaction.Text(warning));
        return new PrestartResult(null, lines);
    }
}
