using System.Globalization;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using Dg.Core.Paths;
using Dg.Core.Process;
using Dg.Daemon.Credentials;

namespace Dg.Daemon.DgDb;

public sealed class AgeRunner : IAgeRunner
{
    public static readonly TimeSpan DefaultTimeout = TimeSpan.FromSeconds(30);

    internal const int StdoutCap = 4096;

    private const int StderrCap = 8192;
    private const string Program = "age";
    private const string DirVariable = "DG_AGE_DIR";
    private const string TimeoutVariable = "DG_AGE_TIMEOUT_MS";
    private const string InstallHint = "install age 1.4.0 or later";
    private const string CannotRun = $"could not run {Program}; {InstallHint}";

    private readonly IReadOnlyDictionary<string, string?> _env;

    public AgeRunner(IReadOnlyDictionary<string, string?> env)
    {
        ArgumentNullException.ThrowIfNull(env);
        _env = env;
    }

    public AgeResult Run(IReadOnlyList<string> arguments, string? stdin)
    {
        ArgumentNullException.ThrowIfNull(arguments);
        var program = Resolve();
        var limit = LimitMilliseconds(_env);
        CaptureResult captured;
        try
        {
            captured = ProcessLauncher.Capture(
                new ProcessStart(program, arguments)
                {
                    Environment = _env,
                    Stdin = stdin is null ? StdinMode.Null : StdinMode.Text,
                    StdinText = stdin,
                },
                TimeSpan.FromMilliseconds(limit),
                StdoutCap,
                StderrCap
            );
        }
        catch (ProcessLaunchException)
        {
            throw new AgeException(CannotRun);
        }
        var stdout = TakeOwnership(captured.Stdout);
        if (captured.TimedOut)
        {
            CryptographicOperations.ZeroMemory(stdout);
            var seconds = (limit / 1000).ToString(CultureInfo.InvariantCulture);
            throw new AgeException($"{Program} did not finish within {seconds} seconds and was stopped");
        }
        return new AgeResult(captured.Status, stdout, Encoding.UTF8.GetString(captured.Stderr.Span))
        {
            Overflowed = captured.Overflowed,
        };
    }

    internal static double LimitMilliseconds(IReadOnlyDictionary<string, string?> env)
    {
        var text = ProcessEnvironment.Get(env, TimeoutVariable);
        return text is not null
            && double.TryParse(text, NumberStyles.Float, CultureInfo.InvariantCulture, out var milliseconds)
            && double.IsFinite(milliseconds)
            && milliseconds > 0
            ? Math.Min(milliseconds, int.MaxValue)
            : DefaultTimeout.TotalMilliseconds;
    }

    private string Resolve()
    {
        if (ProcessEnvironment.Get(_env, DirVariable) is not { Length: > 0 } directory)
            return ExecutableLookup.Which(Program, _env) ?? throw new AgeException(CannotRun);
        if (!Path.IsPathFullyQualified(directory))
            throw new AgeException($"{DirVariable} must be an absolute path");
        var candidate = Path.Combine(directory, Program);
        return RegularFile.Is(candidate)
            ? candidate
            : ExecutableLookup.Which(Program, new Dictionary<string, string?> { ["PATH"] = directory })
                ?? throw new AgeException($"{candidate} is not a file; {InstallHint}");
    }

    private static byte[] TakeOwnership(ReadOnlyMemory<byte> captured)
    {
        var owned = captured.ToArray();
        if (MemoryMarshal.TryGetArray(captured, out var segment) && segment.Array is { } array)
            CryptographicOperations.ZeroMemory(array.AsSpan(segment.Offset, segment.Count));
        return owned;
    }
}
