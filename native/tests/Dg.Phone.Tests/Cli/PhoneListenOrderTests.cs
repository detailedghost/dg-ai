using System.Diagnostics;
using Dg.Core.Abstractions;
using Dg.Core.Cli;
using Dg.Core.Output;
using Dg.Phone.Cli;
using Dg.Phone.Listener;
using Dg.Phone.Store;
using Dg.Phone.Tests.Store.Schema;
using Microsoft.Data.Sqlite;

namespace Dg.Phone.Tests.Cli;

public sealed class PhoneListenOrderTests : IDisposable
{
    private readonly PhoneHomeRig _home = new(database: false);
    private readonly MemoryStream _out = new();
    private readonly MemoryStream _err = new();

    public void Dispose()
    {
        _home.Dispose();
        _out.Dispose();
        _err.Dispose();
    }

    [Fact]
    public async Task Listen_AnotherListenerIsLive_GivesNotNativeBeforeUpgradingAnOlderDatabase()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "the other listener is a POSIX sleep");
        Directory.CreateDirectory(_home.Paths.PhoneRoot);
        using (var connection = SchemaRig.Raw(PhoneDb.PathIn(_home.Paths), SqliteOpenMode.ReadWriteCreate))
        {
            foreach (var statement in SchemaRig.Case("from-7").GetProperty("seed").EnumerateArray())
                SchemaRig.Exec(connection, statement.GetString()!);
        }
        var before = await File.ReadAllBytesAsync(PhoneDb.PathIn(_home.Paths), TestContext.Current.CancellationToken);
        using var other = Process.Start(new ProcessStartInfo("sleep", "30"))!;
        try
        {
            await File.WriteAllTextAsync(PidFile.PathIn(_home.Paths), $$"""{"pid":{{other.Id}}}""", TestContext.Current.CancellationToken);
            var table = new PhoneVerbTable();
            table.Add("listen", new PhoneListenCommand());
            var program = new PhoneProgram(PhoneCommands.LoadTree, table, _home.Env, TerminalWidths.Default, new OutputWriter(_out), new OutputWriter(_err), "9.9.9");

            var exit = await program.RunAsync(["phone", "listen"], TestContext.Current.CancellationToken);

            Assert.Equal(ExitCodes.NotNative, exit);
            Assert.Equal(before, await File.ReadAllBytesAsync(PhoneDb.PathIn(_home.Paths), TestContext.Current.CancellationToken));
        }
        finally
        {
            other.Kill();
            other.WaitForExit();
        }
    }
}
