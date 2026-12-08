using Dg.Hooks.Defs.Repo;
using Dg.Hooks.Shared;

namespace Dg.Hooks.Tests.Repo;

public sealed class DailyPruneOrderTests : IDisposable
{
    private readonly string _root = Directory.CreateTempSubdirectory("dg-prune-order-").FullName;

    public void Dispose() => Directory.Delete(_root, true);

    private sealed class OrderedRunner(List<string> events) : ICommandRunner
    {
        public ValueTask<CommandResult> RunAsync(IReadOnlyList<string> argv, string? cwd, CancellationToken ct)
        {
            var joined = string.Join(' ', argv);
            events.Add($"call {joined}");
            return ValueTask.FromResult(
                joined.EndsWith("stat prune", StringComparison.Ordinal)
                    ? new CommandResult(0, "noise\nstat prune: removed 1 session(s), 0 event(s), 0 item(s)\n", "")
                    : new CommandResult(1, "", "refused\n")
            );
        }
    }

    private sealed class EventWriter(List<string> events) : TextWriter
    {
        public override System.Text.Encoding Encoding => System.Text.Encoding.UTF8;

        public override void Write(string? value)
        {
            if (!string.IsNullOrEmpty(value))
                events.Add($"log {value.TrimEnd('\n')}");
        }
    }

    [Fact]
    public async Task StatPrune_RunsAfterStatePruneAndBeforeWorktreePrune()
    {
        var state = Path.Join(_root, "state");
        var scratch = Path.Join(_root, "scratch");
        var oldBucket = Path.Join(state, "tool", "aaaaaaaa");
        Directory.CreateDirectory(oldBucket);
        var oldFile = Path.Join(oldBucket, "x.txt");
        File.WriteAllText(oldFile, "x");
        var old = DateTime.UtcNow.AddDays(-90);
        File.SetLastWriteTimeUtc(oldFile, old);
        Directory.SetLastWriteTimeUtc(oldBucket, old);
        var main = Path.Join(_root, "main");
        Directory.CreateDirectory(Path.Join(main, ".git", "worktrees", "wt"));
        var worktrees = Path.Join(_root, "worktrees");
        Directory.CreateDirectory(Path.Join(worktrees, "wt"));
        File.WriteAllText(Path.Join(worktrees, "wt", ".git"), $"gitdir: {main}/.git/worktrees/wt\n");
        Directory.CreateDirectory(scratch);
        var vars = new Dictionary<string, string>
        {
            ["AI_STATE_DIR"] = state,
            ["AI_SCRATCH_DIR"] = scratch,
            ["DAILY_PRUNE_WORKTREE_ROOT"] = worktrees,
        };
        List<string> events = [];
        var job = new DailyPruneJob(
            name => vars.TryGetValue(name, out var v) ? v : null,
            Path.Join(_root, "home"),
            new OrderedRunner(events),
            TimeProvider.System,
            new EventWriter(events)
        );

        await job.RunAsync(false, CancellationToken.None);

        var lastState = events.FindLastIndex(e => e.StartsWith("log removed", StringComparison.Ordinal) && e.Contains("/state/", StringComparison.Ordinal));
        var summary = events.FindIndex(e => e == "log stat prune: removed 1 session(s), 0 event(s), 0 item(s)");
        var statCall = events.FindIndex(e => e.StartsWith("call ", StringComparison.Ordinal) && e.EndsWith("stat prune", StringComparison.Ordinal));
        var worktreeCall = events.FindIndex(e => e.StartsWith("call ", StringComparison.Ordinal) && e.EndsWith("worktree prune", StringComparison.Ordinal));
        Assert.True(lastState >= 0, string.Join('\n', events));
        Assert.True(summary > lastState, string.Join('\n', events));
        Assert.True(statCall >= 0 && worktreeCall > statCall, string.Join('\n', events));
        Assert.DoesNotContain("log noise", events);
    }
}
