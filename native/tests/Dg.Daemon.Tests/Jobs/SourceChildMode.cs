#pragma warning disable CA2255
using System.Diagnostics;
using System.Runtime.CompilerServices;
using Dg.Core.Process;
using Dg.Daemon.Tests.Rig;

namespace Dg.Daemon.Tests.Jobs;

internal static class SourceChildMode
{
    public const string Flag = "--dg-source-child";
    public const string Tree = "tree";
    public const string Touch = "touch";
    public const string Line = "git-style output";

    private static readonly TimeSpan Lifetime = TimeSpan.FromSeconds(120);

    [ModuleInitializer]
    internal static void Dispatch()
    {
        var commandLine = Environment.GetCommandLineArgs();
        var index = Array.IndexOf(commandLine, Flag);
        if (index < 0 || index + 1 >= commandLine.Length || commandLine.Contains(SetsidWord.Name))
            return;
        Environment.Exit(Run(commandLine[(index + 1)..]));
    }

    public static ProcessStart Start(string mode, string dir, string pidFile, ProcessStart? template = null)
    {
        var (program, leading) = DispatchChildMode.SelfCommand();
        return (template ?? new ProcessStart(program, [])) with { Program = program, Arguments = [.. leading, Flag, mode, dir, pidFile] };
    }

    private static int Run(string[] args)
    {
        var dir = args[1];
        switch (args[0])
        {
            case Tree:
                var (program, leading) = DispatchChildMode.SelfCommand();
                var info = new ProcessStartInfo(program) { UseShellExecute = false, RedirectStandardOutput = true, RedirectStandardError = true };
                foreach (var word in (string[])[.. leading, Flag, Touch, dir, args[2]])
                    info.ArgumentList.Add(word);
                using (var grandchild = System.Diagnostics.Process.Start(info)!)
                {
                    File.WriteAllText(args[2] + ".tmp", grandchild.Id.ToString(System.Globalization.CultureInfo.InvariantCulture));
                    File.Move(args[2] + ".tmp", args[2], overwrite: true);
                    Console.Out.Write(Line + "\n");
                    Console.Out.Flush();
                    Thread.Sleep(Lifetime);
                }
                return 0;
            case Touch:
                var deadline = DateTime.UtcNow + Lifetime;
                while (DateTime.UtcNow < deadline)
                {
                    Directory.CreateDirectory(dir);
                    File.WriteAllText(Path.Combine(dir, "touched"), DateTime.UtcNow.Ticks.ToString(System.Globalization.CultureInfo.InvariantCulture));
                    Thread.Sleep(50);
                }
                return 0;
            default:
                return 2;
        }
    }
}
