using System.Globalization;
using System.Text;
using Dg.Core.Process;

namespace Dg.Core.Daemon;

public abstract record ProcessIdentity
{
    private ProcessIdentity() { }

    public sealed record Dead : ProcessIdentity;

    public sealed record Unknown : ProcessIdentity;

    public sealed record Found(IReadOnlyList<string> Args, double StartMs) : ProcessIdentity
    {
        public override string ToString() =>
            string.Create(CultureInfo.InvariantCulture, $"Found {{ Args = {Args.Count}, StartMs = {StartMs} }}");
    }
}

/// <summary>Port of process-identity.ts.</summary>
public static partial class ProcessIdentityReader
{
    private const int StartTimeFieldIndex = 19;
    private const double ClockTicksPerSecond = 100;
    private static readonly TimeSpan PsTimeout = TimeSpan.FromSeconds(10);
    private static readonly string[] PsStartFormats = ["ddd MMM d HH:mm:ss yyyy"];

    public static string[] ParseProcCmdline(string text) =>
        (text ?? throw new ArgumentNullException(nameof(text))).Split('\0', StringSplitOptions.RemoveEmptyEntries);

    public static string[] ParsePsCommand(string text)
    {
        ArgumentNullException.ThrowIfNull(text);
        var parts = new List<string>();
        var start = -1;
        for (var i = 0; i <= text.Length; i++)
        {
            var boundary = i == text.Length || char.IsWhiteSpace(text[i]);
            if (boundary && start >= 0)
            {
                parts.Add(text[start..i]);
                start = -1;
            }
            else if (!boundary && start < 0)
                start = i;
        }
        return [.. parts];
    }

    public static double? ProcStartMs(string stat, string procStatText)
    {
        ArgumentNullException.ThrowIfNull(stat);
        ArgumentNullException.ThrowIfNull(procStatText);
        var ticks = JsNumber(StartTicks(stat));
        var boot = BootSeconds(procStatText);
        if (!double.IsFinite(ticks) || boot is null)
            return null;
        return boot.Value * 1000 + ticks / ClockTicksPerSecond * 1000;
    }

    public static double? ParsePsStart(string text)
    {
        ArgumentNullException.ThrowIfNull(text);
        var collapsed = string.Join(' ', ParsePsCommand(text));
        return DateTime.TryParseExact(collapsed, PsStartFormats, CultureInfo.InvariantCulture, DateTimeStyles.AssumeLocal, out var local)
            ? new DateTimeOffset(local).ToUnixTimeMilliseconds()
            : null;
    }

    public static ProcessIdentity Read(int pid)
    {
        if (pid <= 0)
            return new ProcessIdentity.Unknown();
        if (!ProcessSignals.IsAlive(pid, SystemProcessControl.Instance))
            return new ProcessIdentity.Dead();
        if (OperatingSystem.IsLinux())
            return ReadLinux(pid);
        if (OperatingSystem.IsMacOS())
            return ReadPs(pid);
        if (OperatingSystem.IsWindows())
            return ReadWindows(pid);
        return new ProcessIdentity.Unknown();
    }

    private static string? StartTicks(string stat)
    {
        var fields = stat[Math.Min(stat.LastIndexOf(')') + 2, stat.Length)..].Split(' ');
        return fields.Length > StartTimeFieldIndex ? fields[StartTimeFieldIndex] : null;
    }

    private static double JsNumber(string? text)
    {
        if (text is null)
            return double.NaN;
        var trimmed = text.Trim();
        if (trimmed.Length == 0)
            return 0;
        return double.TryParse(trimmed, NumberStyles.Float, CultureInfo.InvariantCulture, out var value) ? value : double.NaN;
    }

    private static double? BootSeconds(string procStatText)
    {
        foreach (var line in procStatText.Split('\n'))
        {
            if (!line.StartsWith("btime", StringComparison.Ordinal))
                continue;
            var rest = line.AsSpan(5);
            var spaces = 0;
            while (spaces < rest.Length && char.IsWhiteSpace(rest[spaces]))
                spaces++;
            var digits = rest[spaces..];
            if (spaces > 0 && digits.Length > 0 && !digits.ContainsAnyExceptInRange('0', '9'))
                return double.Parse(digits, NumberStyles.None, CultureInfo.InvariantCulture);
        }
        return null;
    }

    private static ProcessIdentity ReadLinux(int pid)
    {
        try
        {
            var root = string.Create(CultureInfo.InvariantCulture, $"/proc/{pid}");
            var stat = File.ReadAllText($"{root}/stat");
            if (stat[Math.Min(stat.LastIndexOf(')') + 2, stat.Length)..].StartsWith('Z'))
                return new ProcessIdentity.Dead();
            var args = ParseProcCmdline(File.ReadAllText($"{root}/cmdline"));
            var startMs = ProcStartMs(stat, File.ReadAllText("/proc/stat"));
            return args.Length == 0 || startMs is null ? new ProcessIdentity.Unknown() : new ProcessIdentity.Found(args, startMs.Value);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return ProcessSignals.IsAlive(pid, SystemProcessControl.Instance) ? new ProcessIdentity.Unknown() : new ProcessIdentity.Dead();
        }
    }

    private static ProcessIdentity ReadPs(int pid)
    {
        var command = Ps(pid, "command");
        var lstart = Ps(pid, "lstart");
        if (command is null || lstart is null)
            return ProcessSignals.IsAlive(pid, SystemProcessControl.Instance) ? new ProcessIdentity.Unknown() : new ProcessIdentity.Dead();
        var args = ParsePsCommand(command);
        var startMs = ParsePsStart(lstart);
        return args.Length == 0 || startMs is null ? new ProcessIdentity.Unknown() : new ProcessIdentity.Found(args, startMs.Value);
    }

    private static string? Ps(int pid, string field)
    {
        var env = new Dictionary<string, string?>(StringComparer.Ordinal);
        foreach (System.Collections.DictionaryEntry entry in Environment.GetEnvironmentVariables())
        {
            if (entry.Key is string name)
                env[name] = entry.Value as string;
        }
        env["LC_ALL"] = "C";
        try
        {
            var result = ProcessLauncher.Capture(
                new ProcessStart("ps", ["-o", $"{field}=", "-p", pid.ToString(CultureInfo.InvariantCulture)]) { Environment = env },
                PsTimeout
            );
            return result is { Status: 0, TimedOut: false, Drained: true } ? Encoding.UTF8.GetString(result.Stdout.Span) : null;
        }
        catch (ProcessLaunchException)
        {
            return null;
        }
    }
}
