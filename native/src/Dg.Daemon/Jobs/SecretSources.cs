using System.Text;
using Dg.Core.Credentials;
using Dg.Core.Daemon;
using Dg.Core.Json;
using Dg.Core.Paths;
using Dg.Core.Process;
using Dg.Core.Redact;
using Dg.Daemon.Http;

namespace Dg.Daemon.Jobs;

public enum SecretFetchKind
{
    Fetched,
    NotInstalled,
    Failed,
    Timeout,
    NoText,
    InvalidJson,
    NoKey,
}

/// <summary>An aws-secretsmanager source of jobs/secret-sources.ts.</summary>
public sealed record SecretSource
{
    public required string SecretId { get; init; }

    public required string Region { get; init; }

    public string? Key { get; init; }

    public string? Profile { get; init; }
}

/// <summary>A fetched value or a failure kind with one sanitized line; ToString prints neither.</summary>
public sealed class SecretFetchResult
{
    private SecretFetchResult(SecretFetchKind kind, Secret? value, string detail)
    {
        Kind = kind;
        Value = value;
        Detail = detail;
    }

    public SecretFetchKind Kind { get; }

    public bool Ok => Kind == SecretFetchKind.Fetched;

    public Secret? Value { get; }

    public string Detail { get; }

    public static SecretFetchResult Success(Secret value) => new(SecretFetchKind.Fetched, value, "");

    public static SecretFetchResult Fail(SecretFetchKind kind, string detail = "") => new(kind, null, detail);

    public override string ToString() => $"SecretFetchResult {{ Kind = {Kind} }}";
}

/// <summary>fetchSecret of jobs/secret-sources.ts: a fixed aws argv by full path, no shell, a time limit and an output cap.</summary>
public static class SecretSources
{
    public const int FetchTimeoutMs = 30_000;
    private const int MaxStdoutBytes = 128 * 1024;
    private const int MaxStderrBytes = 16 * 1024;

    private static readonly UTF8Encoding Utf8 = new(false);

    public static Task<SecretFetchResult> FetchAsync(
        SecretSource source,
        IReadOnlyDictionary<string, string> env,
        string? cwd,
        TimeSpan timeout,
        CancellationToken ct
    ) => FetchAsync(source, env, cwd, timeout, env is not null && env.TryGetValue("PATH", out var path) ? path : null, ct);

    /// <param name="searchPath">The PATH that finds aws; the child gets env as it is.</param>
    public static Task<SecretFetchResult> FetchAsync(
        SecretSource source,
        IReadOnlyDictionary<string, string> env,
        string? cwd,
        TimeSpan timeout,
        string? searchPath,
        CancellationToken ct
    )
    {
        ArgumentNullException.ThrowIfNull(source);
        ArgumentNullException.ThrowIfNull(env);
        if (FieldProblem(source) is { } field)
            return Task.FromResult(SecretFetchResult.Fail(SecretFetchKind.Failed, $"the source \"{field}\" is not valid"));
        var childEnv = new Dictionary<string, string?>(StringComparer.Ordinal);
        foreach (var (key, value) in env)
            childEnv[key] = value;
        var aws = ExecutableLookup.Which("aws", new Dictionary<string, string?> { ["PATH"] = searchPath });
        if (aws is null || !Path.IsPathRooted(aws))
            return Task.FromResult(SecretFetchResult.Fail(SecretFetchKind.NotInstalled));
        string[] arguments =
        [
            "secretsmanager",
            "get-secret-value",
            "--secret-id",
            source.SecretId,
            "--region",
            source.Region,
            .. source.Profile is { } profile ? (string[])["--profile", profile] : [],
            "--query",
            "SecretString",
            "--output",
            "text",
        ];
        var start = new ProcessStart(aws, arguments) { Cwd = cwd, Environment = childEnv };
        return Task.Run(() => Run(start, source.Key, timeout), ct);
    }

    private static string? FieldProblem(SecretSource source)
    {
        foreach (var (name, value) in (ReadOnlySpan<(string, string?)>)[("secretId", source.SecretId), ("region", source.Region), ("profile", source.Profile)])
        {
            if (value is not null && (value.Length == 0 || value[0] == '-'))
                return name;
        }
        return null;
    }

    private static SecretFetchResult Run(ProcessStart start, string? key, TimeSpan timeout)
    {
        CaptureResult result;
        try
        {
            result = ProcessLauncher.Capture(start, timeout, MaxStdoutBytes, MaxStderrBytes);
        }
        catch (Exception ex) when (ex is ProcessLaunchException or IOException or InvalidOperationException or System.ComponentModel.Win32Exception)
        {
            return SecretFetchResult.Fail(SecretFetchKind.Failed, FirstLine(ErrorText.Describe(ex)));
        }
        if (result.Overflowed)
            return SecretFetchResult.Fail(SecretFetchKind.Failed, "output is larger than 128 KiB");
        if (result.TimedOut)
            return SecretFetchResult.Fail(SecretFetchKind.Timeout, $"timed out after {JsNumberText.Of(timeout.TotalMilliseconds / 1000)} s");
        if (!result.Drained)
            return SecretFetchResult.Fail(SecretFetchKind.Failed, "output was not fully read");
        SecretRegistry.Default.Note(Utf8.GetString(result.Stdout.Span));
        if (result.Status != 0)
        {
            var line = FirstLine(Utf8.GetString(result.Stderr.Span));
            return SecretFetchResult.Fail(SecretFetchKind.Failed, line.Length > 0 ? line : $"exit {result.Status}");
        }
        return Pick(Utf8.GetString(result.Stdout.Span), key);
    }

    private static SecretFetchResult Pick(string stdout, string? key)
    {
        var text = stdout.EndsWith("\r\n", StringComparison.Ordinal) ? stdout[..^2]
            : stdout.EndsWith('\n') ? stdout[..^1]
            : stdout;
        if (text is "" or "None")
            return SecretFetchResult.Fail(SecretFetchKind.NoText);
        if (key is null)
        {
            SecretRegistry.Default.Note(text);
            return SecretFetchResult.Success(new Secret(text));
        }
        if (!JsJson.TryParse(Utf8.GetBytes(text), out var parsed))
            return SecretFetchResult.Fail(SecretFetchKind.InvalidJson);
        if (!JsRecords.IsRecord(parsed) || !parsed!.TryGetProperty(key, out var value) || value is not { Kind: JsKind.String })
            return SecretFetchResult.Fail(SecretFetchKind.NoKey);
        var picked = value.AsString();
        SecretRegistry.Default.Note(picked);
        return picked.Length == 0 ? SecretFetchResult.Fail(SecretFetchKind.NoText) : SecretFetchResult.Success(new Secret(picked));
    }

    private static string FirstLine(string text)
    {
        foreach (var line in text.Split('\n'))
        {
            var trimmed = JsWhiteSpace.Trim(line);
            if (trimmed.Length > 0)
                return Sanitize.Apply(trimmed);
        }
        return "";
    }
}
