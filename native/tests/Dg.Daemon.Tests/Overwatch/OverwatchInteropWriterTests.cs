using System.Text.Json.Nodes;
using Microsoft.Data.Sqlite;

namespace Dg.Daemon.Tests.Overwatch;

public sealed class OverwatchInteropWriterTests
{
    public const string DirectoryVariable = "DG_DAEMON_INTEROP_DIR";
    public const string Lane = "print";
    public const string Merge = "!298";
    public const string GoLive = "2026-10-24T14:00:00.000Z";
    public const string InvocationId = "invocation-interop";

    [Fact]
    public void Write_OverwatchBoard_LeavesAHomeThatBunReads()
    {
        var target = Environment.GetEnvironmentVariable(DirectoryVariable);
        var scratch = target is null ? Directory.CreateTempSubdirectory("dg-overwatch-interop-").FullName : null;
        var home = Path.Combine(target ?? scratch!, "overwatch");
        Directory.CreateDirectory(home);
        try
        {
            using var store = new StoreHome();
            var now = DateTimeOffset.UtcNow;
            using (var rig = new CliRig(home: store, time: new ManualTimeProvider(now)))
            {
                rig.Rig.Now = now;
                var session = rig.Start("print-agent");
                var cli = rig.Open(session);
                rig.Send(cli, "cli-overwatch-set", new JsonObject { ["chat"] = Lane, ["task"] = "Prepare launch collateral", ["stage"] = "review", ["kind"] = "chat", ["next"] = "Approve copy" });
                rig.Send(cli, "cli-overwatch-merged", new JsonObject { ["mr"] = Merge, ["title"] = "Launch checklist" });
                rig.Send(cli, "cli-overwatch-launch", new JsonObject { ["goLive"] = GoLive });
                Assert.Equal(1, rig.Count("SELECT COUNT(*) FROM overwatch_lanes"));
                Assert.Equal(1, rig.Count("SELECT COUNT(*) FROM overwatch_merges"));
                var inserted = rig.Store.Run<Dg.Daemon.Store.CommandInvocationInserted>(
                    new Dg.Daemon.Store.InsertCommandInvocation(session.SessionId, InvocationId, ["tool", "--", "hello"], "Tool", rig.Store.Now)
                );
                rig.Store.Run<Dg.Daemon.Store.StoreAcked>(
                    new Dg.Daemon.Store.UpdateCommandInvocationResult(inserted.Seq, session.SessionId, InvocationId, "out:hello\n", "warn\n", Truncated: false)
                );
            }
            SqliteConnection.ClearAllPools();
            File.Copy(store.DbPath, Path.Combine(home, "daemon.db"), overwrite: true);
            File.Copy(store.Paths.KeyPath, Path.Combine(home, "key"), overwrite: true);
        }
        finally
        {
            if (scratch is not null)
                Directory.Delete(scratch, recursive: true);
        }
    }
}
