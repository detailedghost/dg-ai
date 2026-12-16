using System.Collections.Immutable;
using Dg.Core.Daemon;
using Dg.Core.Json;
using Dg.Core.Paths;
using Dg.Core.Plugins.Manifest;
using Dg.Daemon.Errors;
using Dg.Daemon.Jobs;

namespace Dg.Daemon.Commands.Job;

/// <summary>addLocal and updateLocal of job-local.ts: one local file as a job, or the jobs of one local folder.</summary>
public static class AddLocal
{
    private static readonly string[] ScriptExtensions = [".ts", ".js", ".mjs", ".cjs"];

    public static async Task RunAsync(JobHost host, SourceArgument given, EntryFlags flags, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(host);
        ArgumentNullException.ThrowIfNull(given);
        var (path, real) = Locate(host, given.Argument);
        if (Directory.Exists(real))
            await AddFolderAsync(host, path, real, given, ct).ConfigureAwait(false);
        else
            await AddFileAsync(host, path, real, given, flags, ct).ConfigureAwait(false);
    }

    private static (string Given, string Real) Locate(JobHost host, string argument)
    {
        var text = argument;
        if (argument == "~" || argument.StartsWith("~/", StringComparison.Ordinal))
            text = Path.Join(host.Lifecycle.EnvValue("HOME") ?? host.Lifecycle.HomeDir, argument[1..]);
        else if (argument.StartsWith('~'))
            throw SourceUrls.Stop("only ~ and ~/ are supported");
        var full = Path.TrimEndingDirectorySeparator(Path.GetFullPath(text, host.Cwd));
        var real = RealPath.Resolve(full);
        return real is not null && Path.Exists(real) ? (full, real) : throw SourceUrls.Stop($"no file or folder at {full}");
    }

    private static async Task AddFileAsync(JobHost host, string path, string real, SourceArgument given, EntryFlags flags, CancellationToken ct)
    {
        if (given.OwnedFlags.Contains("cwd"))
            throw SourceUrls.Stop("the folder of the file is its working directory");
        var stem = SourceKit.Stem(path);
        var name = given.Name ?? stem.ToLowerInvariant();
        if (!JobNames.IsJobName(name))
            throw SourceUrls.Stop(given.Name is null ? $"cannot use \"{stem}\" as a job name — give one with --name" : $"\"--name\" {JobConfig.JobNameRule}");
        JobEntryFlags.AssertOneMode(flags, "job add");
        var parts = JobEntryFlags.CheckEntryFlags(flags, "job add");
        var argv = FileArgv(host, real, given.Rest);
        var credentials = flags.Credential is null ? null : JobEntryFlags.CredentialListFor(flags.Credential, name);
        var entry = JobEntryFlags.EntryFromFlags(flags, parts, argv, Path.GetDirectoryName(real)!, credentials);
        if (JobConfig.ParseJobEntry(name, entry, host.Now, host.Zone) is RejectedJob rejected)
            throw SourceUrls.Stop(rejected.Error);
        var (config, registry) = SourceKit.ReadState(host);
        if (JobSupport.IsInTable(config, name))
            throw SourceUrls.Stop($"a job named \"{name}\" already exists — to change it, run dg job update {name}");
        JobEntryFlags.AssertPrefixFree(name, config, registry.Keys, SourceKit.AddPrefix);
        await JobSupport.EnsureMigratedAsync(host, ct).ConfigureAwait(false);
        var record = new PathSourceRecord(real, [name], null, JsRecords.Object([]), null, SourceMarks.None);
        await CommitAsync(host, name, record, [new DeclaredJob(name, entry)], ct).ConfigureAwait(false);

        if (real != path)
            Say(host, $"stored real path {real}");
        Say(host, $"added job \"{name}\" from {real}");
        Say(host, $"next: dg job enable {name}");
        Say(
            host,
            "after you edit the script, no dg command is needed — a scheduled job uses the new text at its next run, a continuous job at its next start"
        );
    }

    private static string[] FileArgv(JobHost host, string real, ImmutableArray<string> rest)
    {
        if (SourceBuilds.IsExecutable(real, host.Lifecycle.Platform))
            return [real, .. rest];
        if (!ScriptExtensions.Contains(SourceKit.ExtName(Path.GetFileName(real)).ToLowerInvariant()))
            throw SourceUrls.Stop($"{real} is not executable — run chmod +x, or use dg job add --name <name> --cwd <dir> <mode> -- <command>");
        var bun = SourceKit.Which(host, "bun") ?? throw SourceUrls.Stop($"bun is not installed — it is necessary to run {real}");
        return [Path.GetFullPath(bun), real, .. rest];
    }

    private static async Task AddFolderAsync(JobHost host, string path, string real, SourceArgument given, CancellationToken ct)
    {
        if (given.OwnedFlags.Length > 0)
            throw SourceUrls.Stop("the folder declares this in its \"dg\" block");
        if (given.Rest.Length > 0)
            throw SourceUrls.Stop("a folder takes no command after --");
        var stem = Path.GetFileName(path);
        var source = given.Name ?? stem.ToLowerInvariant();
        if (!JobNames.IsJobName(source))
            throw SourceUrls.Stop($"cannot use \"{given.Name ?? stem}\" as a source name — give one with --name");
        var (config, registry) = SourceKit.ReadState(host);
        if (registry.TryGetValue(source, out var existing))
            throw SourceKit.AlreadyAdded(source, existing);
        JobEntryFlags.AssertPrefixFree(source, config, registry.Keys, SourceKit.AddPrefix);
        var (dg, manifest, declaration) = ReadFolderDeclared(host, source, real, SourceKit.AddPrefix);
        foreach (var (name, _) in declaration.Jobs)
        {
            if (JobSupport.IsInTable(config, name))
                throw SourceUrls.Stop($"a job named \"{name}\" already exists");
        }
        SourceKit.RefuseMissingRequires(host, declaration.Requires, SourceKit.AddPrefix);
        var platform = host.Lifecycle.Platform;
        var resolver = SourceKit.Resolver(host, SourceKit.AddPrefix);
        var resolved = SourceBuilds.ResolveJobs(resolver, real, declaration.Jobs, platform);
        var build = declaration.Build is { } declared ? SourceBuilds.ResolveBuild(resolver, real, declared, SourceKit.AddPrefix, platform) : (ImmutableArray<string>?)null;
        host.Say(
            SourceRequest.Format(
                new RequestInput(source, resolved.Jobs, declaration.Credentials, declaration.Requires)
                {
                    Path = real,
                    Build = build,
                    ExistingState = SourceKit.StateFoldersOf(host, resolved.Jobs.Select(job => job.Name)),
                }
            )
        );
        if (build is { } argv && declaration.Build is { } words)
        {
            using var interrupt = new InterruptScope(host, SourceKit.AddPrefix, new UndoList(), () => "");
            try
            {
                await AddSource.RunBuildAsync(host, argv, real, words, "", ct).ConfigureAwait(false);
            }
            catch when (interrupt.Stopping)
            {
                await interrupt.Exited.ConfigureAwait(false);
                throw;
            }
        }
        foreach (var (name, inside) in resolved.InClone)
            SourceBuilds.InsideClone(real, inside, $"job \"{name}\": \"argv\" must stay inside the repository or folder", SourceKit.AddPrefix, platform);

        await JobSupport.EnsureMigratedAsync(host, ct).ConfigureAwait(false);
        var record = WithManifestPin(
            new PathSourceRecord(
                real,
                [.. resolved.Jobs.Select(job => job.Name)],
                JobDeclarations.DeclarationHash(dg),
                declaration.Credentials,
                null,
                SourceMarks.None
            ),
            manifest
        );
        await CommitAsync(host, source, record, resolved.Jobs, ct).ConfigureAwait(false);

        if (real != path)
            Say(host, $"stored real path {real}");
        Say(host, $"added jobs from \"{source}\" at {real}: {string.Join(", ", record.Jobs)}");
        foreach (var name in record.Jobs)
            Say(host, $"next: dg job enable {name}");
        AddSource.SayEnvFiles(host, resolved.Jobs);
    }

    private static async Task CommitAsync(JobHost host, string source, PathSourceRecord record, ImmutableArray<DeclaredJob> jobs, CancellationToken ct)
    {
        var undo = new UndoList();
        using var interrupt = new InterruptScope(host, SourceKit.AddPrefix, undo, () => "");
        try
        {
            await JobSupport
                .WithConfigLockAsync(
                    host,
                    () =>
                    {
                        SourceKit.CommitToDisk(host, source, record, jobs, undo);
                        return ValueTask.FromResult(0);
                    },
                    ct
                )
                .ConfigureAwait(false);
        }
        catch when (interrupt.Stopping)
        {
            await interrupt.Exited.ConfigureAwait(false);
            throw;
        }
        if (interrupt.Stopping)
            await interrupt.Exited.ConfigureAwait(false);
    }

    public static PathSourceRecord WithManifestPin(PathSourceRecord record, PluginManifest? manifest)
    {
        ArgumentNullException.ThrowIfNull(record);
        if (manifest is null)
            return record;
        var order = record.KeyOrder.IsDefaultOrEmpty ? record.KeyOrder : [.. record.KeyOrder.Where(key => key != "pin"), "pin"];
        return record with { Pin = PluginManifests.PinOf(manifest), KeyOrder = order };
    }

    public static Declared ReadFolderDeclared(JobHost host, string source, string dir, string prefix)
    {
        ArgumentNullException.ThrowIfNull(host);
        var found = PluginManifests.ReadFolderManifest(dir);
        var dg = found is not null ? found.Dg : ReadFolderPackage(dir, prefix);
        var package = JsRecords.Object([new("dg", dg)]);
        var declaration = JobDeclarations.ParseJobDeclaration(package, SourceKit.ContextOf(host, source, dir), host.Now, host.Zone);
        if (!declaration.IsOk)
            throw SourceUrls.Stop(declaration.Error!, prefix);
        if (declaration.Value.Jobs.Length == 0)
            throw SourceUrls.Stop($"{dir} declares no jobs", prefix);
        return new Declared(dg, found?.Manifest, declaration.Value);
    }

    private static JsValue ReadFolderPackage(string dir, string prefix)
    {
        var noBlock = SourceUrls.Stop($"{dir} has no package.json with a \"dg\" key", prefix);
        FileReadOutcome outcome;
        byte[] bytes;
        try
        {
            outcome = RegularFileRead.TryRead(Path.Join(dir, "package.json"), SourceGit.MaxPackageJsonBytes, out bytes);
        }
        catch (Exception failure) when (failure is IOException or UnauthorizedAccessException)
        {
            throw noBlock;
        }
        if (outcome is FileReadOutcome.Missing or FileReadOutcome.NotRegular)
            throw noBlock;
        if (outcome == FileReadOutcome.TooLarge)
            throw SourceUrls.Stop("package.json is larger than 256 KiB", prefix);
        if (!JsJson.TryParse(bytes, out var package))
            throw SourceUrls.Stop("package.json is not valid JSON", prefix);
        return JsRecords.IsRecord(package) && package!.TryGetProperty("dg", out var dg) ? dg! : throw noBlock;
    }

    public static void Say(JobHost host, string text)
    {
        ArgumentNullException.ThrowIfNull(host);
        host.Say(Sanitize.Apply(text));
    }
}
