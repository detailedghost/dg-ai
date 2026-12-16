using System.Collections.Immutable;
using System.Text;
using Dg.Core.Daemon;
using Dg.Core.Json;
using Dg.Core.Paths;
using Dg.Core.Process;
using Dg.Core.Plugins.Manifest;

namespace Dg.Daemon.Jobs;

public sealed record GitResult(int Code, string Stdout, string Stderr)
{
    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("Code = ").Append(Code);
        return true;
    }
}

/// <summary>The two child kinds of the source verbs: git with piped output and a build with inherited stdio.</summary>
public interface ISourceProcesses
{
    ValueTask<GitResult> RunGitAsync(ProcessStart start, CancellationToken ct);

    ValueTask<int> RunBuildAsync(ProcessStart start, CancellationToken ct);
}

/// <summary>What a git run reads from the verb: the children, the environment it starts from and the terminal state.</summary>
public sealed record GitContext(ISourceProcesses Processes, IReadOnlyDictionary<string, string?> Env, bool Terminal)
{
    public string Prefix { get; init; } = SourceUrls.Prefix;

    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("Terminal = ").Append(Terminal).Append(", Prefix = ").Append(Prefix);
        return true;
    }
}

/// <summary>Where a declaration is read from: the clone of one source.</summary>
public sealed record DeclaredAt(DeclarationContext Context, string Url, DateTimeOffset Now, TimeZoneInfo Zone)
{
    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("Context = ").Append(Context).Append(", Url = ").Append(SourceUrls.DisplayUrl(Url));
        return true;
    }
}

/// <summary>A declaration with the dg block it came from and the plugin.toml manifest, when the tree has one.</summary>
public sealed record Declared(JsValue Dg, PluginManifest? Manifest, Declaration Declaration);

/// <summary>The git half of job-source.ts: gitEnv, the SAFE_GIT flags, findRef, resolveRef, treeOf and the block reads.</summary>
public static class SourceGit
{
    public const int MaxPackageJsonBytes = 256 * 1024;

    public static readonly ImmutableArray<string> Safe = ["-c", "protocol.ext.allow=never", "-c", "protocol.fd.allow=never"];

    public static readonly ImmutableArray<string> Hardened =
        ["-c", $"core.hooksPath={(OperatingSystem.IsWindows() ? "\\\\.\\nul" : "/dev/null")}", "-c", "core.fsmonitor=false"];

    private static readonly string[] LocalEnv =
    [
        "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_CONFIG", "GIT_CONFIG_PARAMETERS", "GIT_CONFIG_COUNT", "GIT_OBJECT_DIRECTORY", "GIT_DIR",
        "GIT_WORK_TREE", "GIT_IMPLICIT_WORK_TREE", "GIT_GRAFT_FILE", "GIT_INDEX_FILE", "GIT_NO_REPLACE_OBJECTS", "GIT_REPLACE_REF_BASE",
        "GIT_PREFIX", "GIT_SHALLOW_FILE", "GIT_COMMON_DIR", "GIT_NAMESPACE", "GIT_INTERNAL_SUPER_PREFIX",
    ];

    public static IReadOnlyDictionary<string, string?> EnvOf(GitContext context)
    {
        ArgumentNullException.ThrowIfNull(context);
        var env = new Dictionary<string, string?>(ProcessEnvironment.Comparer);
        foreach (var (key, value) in context.Env)
            env[key] = value;
        env["GIT_LFS_SKIP_SMUDGE"] = "1";
        foreach (var name in LocalEnv)
            env.Remove(name);
        if (!context.Terminal)
        {
            env["GIT_TERMINAL_PROMPT"] = "0";
            if (!env.TryGetValue("GIT_SSH_COMMAND", out var ssh) || ssh is null)
                env["GIT_SSH_COMMAND"] = "ssh -o BatchMode=yes";
        }
        return env;
    }

    public static ProcessStart StartOf(GitContext context, IReadOnlyList<string> args, string? cwd)
    {
        ArgumentNullException.ThrowIfNull(context);
        ArgumentNullException.ThrowIfNull(args);
        var git = ExecutableLookup.Which("git", context.Env) is { } found && Path.IsPathRooted(found)
            ? found
            : throw SourceUrls.Stop("git is not installed", context.Prefix);
        return new ProcessStart(git, [.. Safe, .. Hardened, .. args])
        {
            Cwd = cwd,
            Environment = EnvOf(context),
            Stdin = context.Terminal ? StdinMode.Inherit : StdinMode.Null,
            Stdout = OutputMode.Pipe,
            Stderr = OutputMode.Pipe,
        };
    }

    public static ValueTask<GitResult> RunAsync(GitContext context, IReadOnlyList<string> args, string? cwd, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(context);
        return context.Processes.RunGitAsync(StartOf(context, args, cwd), ct);
    }

    public static bool IsFullSha(string value)
    {
        ArgumentNullException.ThrowIfNull(value);
        if (value.Length != 40)
            return false;
        foreach (var c in value)
        {
            if (!char.IsAsciiDigit(c) && c is not (>= 'a' and <= 'f'))
                return false;
        }
        return true;
    }

    public static async ValueTask<string?> FindRefAsync(GitContext context, string cloneDir, string? reference, CancellationToken ct)
    {
        if (reference is not null && IsFullSha(reference))
        {
            var exists = await RunAsync(context, ["cat-file", "-e", $"{reference}^{{commit}}"], cloneDir, ct).ConfigureAwait(false);
            return exists.Code == 0 ? reference : null;
        }
        if (reference is null)
            return await VerifyAsync(context, cloneDir, "refs/remotes/origin/HEAD", ct).ConfigureAwait(false);
        return await VerifyAsync(context, cloneDir, $"refs/tags/{reference}", ct).ConfigureAwait(false)
            ?? await VerifyAsync(context, cloneDir, $"refs/remotes/origin/{reference}", ct).ConfigureAwait(false);
    }

    private static async ValueTask<string?> VerifyAsync(GitContext context, string cloneDir, string name, CancellationToken ct)
    {
        var result = await RunAsync(context, ["rev-parse", "--verify", "--end-of-options", $"{name}^{{commit}}"], cloneDir, ct).ConfigureAwait(false);
        var sha = result.Stdout.Trim();
        return result.Code == 0 && IsFullSha(sha) ? sha : null;
    }

    public static async ValueTask<string> ResolveRefAsync(GitContext context, string cloneDir, string? reference, string url, CancellationToken ct) =>
        await FindRefAsync(context, cloneDir, reference, ct).ConfigureAwait(false)
        ?? throw SourceUrls.Stop($"ref \"{reference ?? "HEAD"}\" does not resolve in {SourceUrls.DisplayUrl(url)}", context.Prefix);

    public static async ValueTask<string> TreeOfAsync(GitContext context, string cloneDir, CancellationToken ct)
    {
        var tree = (await RunAsync(context, ["rev-parse", "HEAD^{tree}"], cloneDir, ct).ConfigureAwait(false)).Stdout.Trim();
        return JobSources.IsTreeId(tree) ? tree : throw SourceUrls.Stop("git did not give a tree id");
    }

    public static string FirstLine(string text)
    {
        ArgumentNullException.ThrowIfNull(text);
        foreach (var line in text.Split('\n'))
        {
            if (line.Trim().Length > 0)
                return line.Trim();
        }
        return "no output";
    }

    public static async ValueTask<JsValue?> ReadBlockAsync(GitContext context, string cloneDir, string sha, string url, string prefix, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(context);
        var (code, mode, size) = await ListAsync(context, cloneDir, sha, "package.json", ct).ConfigureAwait(false);
        if (code != 0 || mode.Length == 0)
            throw SourceUrls.Stop($"{SourceUrls.DisplayUrl(url)} has no package.json", prefix);
        if (!mode.StartsWith("100", StringComparison.Ordinal))
            throw SourceUrls.Stop("package.json is not a regular file", prefix);
        if (size > MaxPackageJsonBytes)
            throw SourceUrls.Stop("package.json is larger than 256 KiB", prefix);
        var shown = await RunAsync(context, ["show", $"{sha}:package.json"], cloneDir, ct).ConfigureAwait(false);
        if (shown.Code != 0)
            throw SourceUrls.Stop($"{SourceUrls.DisplayUrl(url)} has no package.json", prefix);
        return JsJson.TryParse(Encoding.UTF8.GetBytes(shown.Stdout), out var package) ? package : throw SourceUrls.Stop("package.json is not valid JSON", prefix);
    }

    private static async ValueTask<string?> ReadManifestTextAsync(GitContext context, string cloneDir, string sha, string prefix, CancellationToken ct)
    {
        var file = PluginManifests.ManifestFile;
        var (code, mode, size) = await ListAsync(context, cloneDir, sha, file, ct).ConfigureAwait(false);
        if (code != 0 || mode.Length == 0)
            return null;
        if (!mode.StartsWith("100", StringComparison.Ordinal))
            throw SourceUrls.Stop($"{file} is not a regular file", prefix);
        if (size > PluginManifests.MaxManifestBytes)
            throw SourceUrls.Stop($"{file} is larger than 64 KiB", prefix);
        var shown = await RunAsync(context, ["show", $"{sha}:{file}"], cloneDir, ct).ConfigureAwait(false);
        return shown.Code == 0 ? shown.Stdout : throw SourceUrls.Stop($"could not read {file}", prefix);
    }

    private static async ValueTask<(int Code, string Mode, double Size)> ListAsync(GitContext context, string cloneDir, string sha, string file, CancellationToken ct)
    {
        var listing = await RunAsync(context, ["ls-tree", "-l", "-z", sha, "--", file], cloneDir, ct).ConfigureAwait(false);
        var header = listing.Stdout.Split('\t')[0];
        var fields = header.Split([' ', '\t', '\n', '\r', '\f', '\v'], StringSplitOptions.RemoveEmptyEntries);
        var mode = fields.Length > 0 ? fields[0] : "";
        var size = fields.Length > 3 && double.TryParse(fields[3], System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out var parsed)
            ? parsed
            : double.NaN;
        return (listing.Code, mode, size);
    }

    public static async ValueTask<Declared> ReadDeclaredAsync(GitContext context, DeclaredAt at, string sha, string prefix, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(at);
        var cloneDir = at.Context.SourceDir;
        var text = await ReadManifestTextAsync(context, cloneDir, sha, prefix, ct).ConfigureAwait(false);
        var found = text is null ? null : PluginManifests.ParseFolderManifest(text, $"{SourceUrls.DisplayUrl(at.Url)}:{PluginManifests.ManifestFile}");
        JsValue? package = found is not null ? JsRecords.Object([new("dg", found.Dg)]) : await ReadBlockAsync(context, cloneDir, sha, at.Url, prefix, ct).ConfigureAwait(false);
        if (!JsRecords.IsRecord(package) || !package!.TryGetProperty("dg", out var dg))
            throw SourceUrls.Stop($"{SourceUrls.DisplayUrl(at.Url)} has no \"dg\" key in package.json", prefix);
        var declaration = JobDeclarations.ParseJobDeclaration(package, at.Context, at.Now, at.Zone);
        if (!declaration.IsOk)
            throw SourceUrls.Stop(declaration.Error!, prefix);
        if (declaration.Value.Jobs.Length == 0)
            throw SourceUrls.Stop($"{SourceUrls.DisplayUrl(at.Url)} declares no jobs", prefix);
        return new Declared(dg!, found?.Manifest, declaration.Value);
    }
}
