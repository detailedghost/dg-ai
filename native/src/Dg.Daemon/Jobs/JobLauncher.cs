using Dg.Core.Paths;
using System.Text;
using Dg.Core.Daemon;
using Dg.Daemon.Dispatch;
using Dg.Daemon.Services;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Jobs;

/// <summary>What the launcher reads from the daemon: its environment, its URL, the paths and the credential reader.</summary>
public sealed record JobLaunchInputs
{
    public required IReadOnlyDictionary<string, string?> DaemonEnvironment { get; init; }

    public required string DaemonUrl { get; init; }

    public required string GrantsDir { get; init; }

    public required string JobStateRoot { get; init; }

    public required Func<string, string?> ReadCredential { get; init; }

    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("DaemonUrl = ").Append(DaemonUrl);
        return true;
    }
}

/// <summary>The child environment of one job, or the Bun error; ToString prints no variable.</summary>
public sealed class JobEnvironmentResult
{
    private JobEnvironmentResult(IReadOnlyDictionary<string, string> variables, IReadOnlyList<string> warnings, string? error)
    {
        Variables = variables;
        Warnings = warnings;
        Error = error;
    }

    /// <summary>The credential-bound values, for the log scrubber.</summary>
    internal IReadOnlyList<string> BoundValues { get; init; } = [];

    public bool IsOk => Error is null;

    public IReadOnlyDictionary<string, string> Variables { get; }

    public IReadOnlyList<string> Warnings { get; }

    public string? Error { get; }

    internal static JobEnvironmentResult Ok(IReadOnlyDictionary<string, string> variables, IReadOnlyList<string> warnings, IReadOnlyList<string> bound) =>
        new(variables, warnings, null) { BoundValues = bound };

    internal static JobEnvironmentResult Fail(string error, IReadOnlyList<string> warnings) =>
        new(new Dictionary<string, string>(StringComparer.Ordinal), warnings, error);

    public override string ToString() => IsOk ? $"JobEnvironmentResult {{ Keys = {Variables.Count} }}" : "JobEnvironmentResult { Failed }";
}

/// <summary>buildJobEnv of jobs/launcher.ts: allowlist, passEnv, envFile, credential-bound variables, then the injected keys.</summary>
public static class JobLauncher
{
    public const string GrantPrefixKey = "DG_CREDENTIAL_GRANT_PREFIX";
    public const string GrantFileKey = "DG_CREDENTIAL_GRANT_FILE";

    public static string LogFile(string logDir, string name) => Path.Join(logDir, $"service-{name}.log");

    public static JobEnvironmentResult BuildEnvironment(JobEntry entry, JobLaunchInputs inputs)
    {
        ArgumentNullException.ThrowIfNull(entry);
        ArgumentNullException.ThrowIfNull(inputs);
        var boundValues = ReadBoundCredentials(entry, inputs.ReadCredential);
        if (!boundValues.IsOk)
            return JobEnvironmentResult.Fail(boundValues.Error!, []);
        var warnings = new List<string>();
        var env = BuildBase(entry, inputs.DaemonEnvironment, warnings, out var error);
        if (env is null)
            return JobEnvironmentResult.Fail(error!, warnings);
        foreach (var (key, value) in boundValues.Value)
            env[key] = value;
        env["DG_SERVICE_API"] = "1";
        env["DG_SERVICE_LABEL"] = entry.Name;
        env["DG_DAEMON_URL"] = inputs.DaemonUrl;
        env["DG_SERVICE_STATE_DIR"] = JobNames.JobStateDir(inputs.JobStateRoot, entry.Name);
        if (inputs.DaemonEnvironment.TryGetValue("DG_HOME", out var home) && !string.IsNullOrEmpty(home))
            env["DG_HOME"] = home;
        if (!string.IsNullOrEmpty(entry.Grant))
        {
            env[GrantPrefixKey] = entry.Grant;
            env[GrantFileKey] = GrantTokenFile.PathOf(inputs.GrantsDir, entry.Grant);
        }
        else
        {
            env.Remove(GrantPrefixKey);
            env.Remove(GrantFileKey);
        }
        var bound = new List<string>(boundValues.Value.Count);
        foreach (var value in boundValues.Value.Values)
            bound.Add(value);
        return JobEnvironmentResult.Ok(env, warnings, bound);
    }

    /// <summary>buildBaseEnv: the allowlist, the passEnv names and the env file; null with the error when the env file fails.</summary>
    public static Dictionary<string, string>? BuildBase(
        JobEntry entry,
        IReadOnlyDictionary<string, string?> daemon,
        List<string> warnings,
        out string? error
    )
    {
        ArgumentNullException.ThrowIfNull(entry);
        ArgumentNullException.ThrowIfNull(daemon);
        ArgumentNullException.ThrowIfNull(warnings);
        error = null;
        var env = EnvAllowlist.BuildAllowedEnv(daemon, OperatingSystem.IsWindows());
        foreach (var name in entry.PassEnv)
        {
            if (ProcessEnvironment.Get(daemon, name) is { } value)
                env[name] = value;
            else
                warnings.Add($"service {entry.Name}: passEnv name {name} is not set in the daemon environment");
        }
        if (entry.EnvFile is { Length: > 0 } envFile)
        {
            var loaded = EnvFile.Load(envFile);
            if (!loaded.IsOk)
            {
                error = loaded.Error;
                return null;
            }
            foreach (var (key, value) in loaded.Value)
                env[key] = value;
        }
        return env;
    }

    /// <summary>readBoundCredentials: each credentialEnv binding read below the grant prefix.</summary>
    public static WireResult<IReadOnlyDictionary<string, string>> ReadBoundCredentials(JobEntry entry, Func<string, string?> readCredential)
    {
        ArgumentNullException.ThrowIfNull(entry);
        ArgumentNullException.ThrowIfNull(readCredential);
        var env = new Dictionary<string, string>(StringComparer.Ordinal);
        var grant = entry.Grant ?? "";
        if (
            entry.CredentialEnv.Length > 0
            && (CredentialsFormat.IsReservedPrefix(grant) || CredentialsFormat.JsLowerCase(grant) == CredentialsFormat.SealedPrefix)
        )
            return WireResult<IReadOnlyDictionary<string, string>>.Fail($"credential prefix {grant} is reserved and cannot bind an environment variable");
        foreach (var (variable, name) in entry.CredentialEnv)
        {
            string? value;
            try
            {
                value = readCredential($"{entry.Grant ?? "undefined"}/{name}");
            }
            catch (Exception ex) when (ex is not OutOfMemoryException)
            {
                return WireResult<IReadOnlyDictionary<string, string>>.Fail(ErrorText.Describe(ex));
            }
            if (value is null)
                return WireResult<IReadOnlyDictionary<string, string>>.Fail($"credential {name} is missing — run dg job setup {entry.Name}");
            if (value.Contains('\0', StringComparison.Ordinal))
                return WireResult<IReadOnlyDictionary<string, string>>.Fail($"credential {name} cannot be an environment variable");
            env[variable] = value;
        }
        return WireResult<IReadOnlyDictionary<string, string>>.Ok(env);
    }
}
