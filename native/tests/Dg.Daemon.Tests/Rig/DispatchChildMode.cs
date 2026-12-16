#pragma warning disable CA2255
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Text;
using Dg.Core.Process;

namespace Dg.Daemon.Tests.Rig;

internal static class DispatchChildMode
{
    public const string Flag = "--dg-dispatch-child";
    public const string EchoArgs = "echo-args";
    public const string ExitCode = "exit-code";
    public const string EnvProbe = "env-probe";
    public const string Flood = "flood";
    public const string SleepIgnoreTerm = "sleep-ignore-term";
    public const string WaitGate = "wait-gate";
    public const string RawFf = "raw-ff";

    public const int ExitStatus = 4;
    public const string Absent = "absent";
    public const string BeforeKill = "before-kill";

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

    public static (string Program, string[] Leading) SelfCommand()
    {
        var path = Environment.ProcessPath ?? throw new InvalidOperationException("no process path");
        if (Path.GetFileNameWithoutExtension(path) == "dotnet")
            return (path, [Environment.GetCommandLineArgs()[0]]);
        if (!OperatingSystem.IsWindows() && Dotnet() is { } host && Assembly() is { } assembly)
            return (host, [assembly]);
        return (path, []);
    }

    private static string? Assembly()
    {
        var entry = Environment.GetCommandLineArgs()[0];
        var dll = entry.EndsWith(".dll", StringComparison.OrdinalIgnoreCase) ? entry : entry + ".dll";
        return File.Exists(dll) ? dll : null;
    }

    public static string? Dotnet() =>
        Environment.GetEnvironmentVariable("DOTNET_ROOT") is { Length: > 0 } root && File.Exists(Path.Combine(root, "dotnet"))
            ? Path.Combine(root, "dotnet")
            : Dg.Core.Paths.ExecutableLookup.Which("dotnet");

    public static string[] Arguments(string mode, params string[] rest)
    {
        var (_, leading) = SelfCommand();
        return [.. leading, Flag, mode, .. rest];
    }

    private static int Run(string[] args)
    {
        var rest = args[1..];
        switch (args[0])
        {
            case EchoArgs:
                Write(Console.OpenStandardOutput(), string.Join('|', rest));
                return 0;
            case ExitCode:
                return ExitStatus;
            case EnvProbe:
                Write(Console.OpenStandardOutput(), Environment.GetEnvironmentVariable(rest[0]) ?? Absent);
                return 0;
            case Flood:
                var count = int.Parse(rest[0], System.Globalization.CultureInfo.InvariantCulture);
                Write(Console.OpenStandardOutput(), new string('a', count));
                Write(Console.OpenStandardError(), new string('b', count));
                Thread.Sleep(Lifetime);
                return 0;
            case RawFf:
                var raw = new byte[int.Parse(rest[0], System.Globalization.CultureInfo.InvariantCulture)];
                Array.Fill(raw, (byte)0xff);
                using (var stdout = Console.OpenStandardOutput())
                {
                    stdout.Write(raw);
                    stdout.Flush();
                }
                return 0;
            case SleepIgnoreTerm:
                using (Ignore())
                {
                    Write(Console.OpenStandardOutput(), BeforeKill);
                    Thread.Sleep(Lifetime);
                }
                return 0;
            case WaitGate:
                var deadline = DateTime.UtcNow + Lifetime;
                while (!File.Exists(rest[0]) && DateTime.UtcNow < deadline)
                    Thread.Sleep(20);
                Write(Console.OpenStandardOutput(), "done");
                return 0;
            default:
                return 2;
        }
    }

    private static PosixSignalRegistration? Ignore()
    {
        try
        {
            return PosixSignalRegistration.Create(PosixSignal.SIGTERM, context => context.Cancel = true);
        }
        catch (PlatformNotSupportedException)
        {
            return null;
        }
    }

    private static void Write(Stream stream, string text)
    {
        using (stream)
        {
            stream.Write(Encoding.UTF8.GetBytes(text));
            stream.Flush();
        }
    }
}
