using System.Diagnostics;
using Dg.Phone.Listener;

namespace Dg.Phone.Tests.Listener;

public sealed class LockHolderTests
{
    private const string ArgsFile = "listener/args.json";

    public static TheoryData<string> ArgNotes => PhoneFixtures.RowNames(ArgsFile, "rows", "note");

    private static Process Start(params string[] arguments)
    {
        var info = new ProcessStartInfo("/bin/sh") { UseShellExecute = false };
        foreach (var argument in arguments)
            info.ArgumentList.Add(argument);
        return Process.Start(info)!;
    }

    private static void Stop(Process process)
    {
        process.Kill();
        process.WaitForExit();
        process.Dispose();
    }

    [Theory]
    [MemberData(nameof(ArgNotes))]
    public void IsListenerArgs_FixtureCommandLine_MatchesTheBunListener(string note)
    {
        var row = PhoneFixtures.Row(ArgsFile, "rows", note, "note");

        var args = row.GetProperty("args").EnumerateArray().Select(a => a.GetString()!).ToArray();

        Assert.Equal(row.GetProperty("isListener").GetBoolean(), LockHolder.IsListenerArgs(args));
    }

    [Fact]
    public void IsListenerArgs_TheCommandLineOfTheNativeListener_IsAListener()
    {
        Assert.True(LockHolder.IsListenerArgs(["/usr/local/bin/dg", "agent", "phone", "listen"]));
    }

    [Fact]
    public void FromLookupText_FailedOrEmptyLookup_IsUnknownAndARealCommandLineIsWords()
    {
        Assert.IsType<ProcessUnknown>(LockHolder.FromLookupText(1, ""));
        Assert.IsType<ProcessUnknown>(LockHolder.FromLookupText(0, ""));
        Assert.IsType<ProcessUnknown>(LockHolder.FromLookupText(0, "   "));
        Assert.IsType<ProcessUnknown>(LockHolder.FromLookupText(null, null));
        Assert.Equal(
            ["C:\\dg\\dg-agent.exe", "phone", "listen"],
            Assert
                .IsType<ProcessWords>(
                    LockHolder.FromLookupText(0, "C:\\dg\\dg-agent.exe phone listen\r\n")
                )
                .Words
        );
        Assert.Equal(
            ["notepad.exe"],
            Assert.IsType<ProcessWords>(LockHolder.FromLookupText(0, "notepad.exe")).Words
        );
    }

    [Fact]
    public void IsZombieStat_StateZ_IsZombieAndStateSIsNot()
    {
        Assert.True(LockHolder.IsZombieStat("123 (phone listen) Z 1 123 123 0 -1"));
        Assert.False(LockHolder.IsZombieStat("123 (phone listen) S 1 123 123 0 -1"));
        Assert.True(LockHolder.IsZombieStat("123 (a) b) Z 1"));
        Assert.False(LockHolder.IsZombieStat("123 (x)"));
    }

    [Fact]
    public void ProcessAlive_ZombieIsDeadAndASleepingProcessIsAlive()
    {
        Assert.False(LockHolder.ProcessAlive(7, _ => "7 (x) Z 1", _ => true));
        Assert.True(LockHolder.ProcessAlive(7, _ => "7 (x) S 1", _ => true));
        Assert.False(LockHolder.ProcessAlive(7, _ => "7 (x) S 1", _ => false));
        Assert.True(LockHolder.ProcessAlive(7, _ => null, _ => true));
    }

    [Fact]
    public void IsAlive_ThisProcessAndAnExitedChild_AreToldApart()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "needs a POSIX shell");
        using var child = Start("-c", "exit 0");
        child.WaitForExit();

        Assert.True(LockHolder.IsAlive(Environment.ProcessId));
        Assert.False(LockHolder.IsAlive(child.Id));
    }

    [Fact]
    public void ReadArgs_NonPositivePid_IsUnknown()
    {
        Assert.IsType<ProcessUnknown>(LockHolder.ReadArgs(0));
        Assert.IsType<ProcessUnknown>(LockHolder.ReadArgs(-4));
    }

    [Fact]
    public void Verdict_ExitedChild_IsForeignAndDoesNotThrow()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "needs a POSIX shell");
        using var child = Start("-c", "exit 0");
        child.WaitForExit();

        Assert.Equal(HolderVerdict.Foreign, LockHolder.Verdict(child.Id));
    }

    [Fact]
    public void Verdict_ProcessWhoseCommandLineNamesPhoneAndListen_IsOurs()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "needs a POSIX shell");
        var child = Start("-c", "sleep 30; :", "phone", "listen");
        try
        {
            Assert.Equal(
                HolderVerdict.Ours,
                VerdictWhen(child.Id, verdict => verdict == HolderVerdict.Ours)
            );
        }
        finally
        {
            Stop(child);
        }
    }

    private static HolderVerdict VerdictWhen(int pid, Func<HolderVerdict, bool> settled)
    {
        var deadline = DateTime.UtcNow.AddSeconds(5);
        var verdict = LockHolder.Verdict(pid);
        while (!settled(verdict) && DateTime.UtcNow < deadline)
        {
            Thread.Sleep(10);
            verdict = LockHolder.Verdict(pid);
        }
        return verdict;
    }

    [Fact]
    public void Verdict_UnrelatedProcess_IsForeign()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "needs a POSIX shell");
        var child = Start("-c", "sleep 30");
        try
        {
            Assert.Equal(
                HolderVerdict.Foreign,
                VerdictWhen(child.Id, verdict => verdict != HolderVerdict.Unknown)
            );
        }
        finally
        {
            Stop(child);
        }
    }
}
