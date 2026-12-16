using Dg.Core.Process;

namespace Dg.Core.Tests.Process;

internal static class ChildProcesses
{
    public const string Flag = "--dg-child";
    public const string Echo = "echo";
    public const string Sleep = "sleep";
    public const string IgnoreTerm = "ignore-term";
    public const string Tree = "tree";
    public const string DetachParent = "detach-parent";
    public const string Cwd = "cwd";
    public const string Stdin = "stdin";
    public const string Env = "env";
    public const string EnvKey = "DG_CHILD_PROBE";
    public const string EnvAbsent = "absent";

    public const string StdoutLine = "child-stdout-line";
    public const string StderrLine = "child-stderr-line";
    public const int EchoExitCode = 7;
    public const string GrandchildKey = "grandchild=";
    public const string PidKey = "pid=";
    public const string ReadyLine = "ready";
    public static readonly TimeSpan Lifetime = TimeSpan.FromSeconds(120);

    public static ProcessStart Start(string mode, string? cwd = null)
    {
        var (program, leading) = SelfCommand();
        var start = new ProcessStart(program, [.. leading, Flag, mode]);
        return cwd is null ? start : start with { Cwd = cwd };
    }

    public static (string Program, string[] Leading) SelfCommand()
    {
        var path = Environment.ProcessPath ?? throw new InvalidOperationException("no process path");
        return Path.GetFileNameWithoutExtension(path) == "dotnet"
            ? (path, [Environment.GetCommandLineArgs()[0]])
            : (path, []);
    }

    public static string? ModeFrom(string[] commandLine)
    {
        var index = Array.IndexOf(commandLine, Flag);
        return index >= 0 && index + 1 < commandLine.Length ? commandLine[index + 1] : null;
    }
}
