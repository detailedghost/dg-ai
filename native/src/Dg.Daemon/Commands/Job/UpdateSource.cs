using System.Collections.Immutable;
using Dg.Core.Daemon;
using Dg.Core.Json;
using Dg.Daemon.Config;
using Dg.Daemon.Errors;
using Dg.Daemon.Jobs;

namespace Dg.Daemon.Commands.Job;

/// <summary>updateSource of job-update.ts and updateLocal of job-local.ts.</summary>
public static class UpdateSource
{
    private const string Prefix = SourceKit.UpdatePrefix;

    private static DaemonCliException Stop(string message) => SourceUrls.Stop(message, Prefix);

    private static Declaration Empty => new([], JsRecords.Object([]), [], null);

    public static async Task GitAsync(JobHost host, string name, bool yes, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(host);
        if (File.Exists(host.Paths.DaemonConfigPath))
            await JobSupport.EnsureMigratedAsync(host, ct).ConfigureAwait(false);
        var first = SourceKit.ReadState(host);
        if (JobSources.FindRecordByJob(first.Registry, name) is not { Record: GitSourceRecord record } found)
            throw JobVerbs.NotFound(name);
        var source = found.Source;
        var cloneDir = JobNames.JobSourceDir(host.Paths.JobsDir, source);
        var git = SourceKit.GitContextOf(host, Prefix);
        ValueTask<GitResult> Run(IReadOnlyList<string> args) => SourceGit.RunAsync(git, args, cloneDir, ct);
        if (SourceKit.Which(host, "git") is null)
            throw Stop("git is not installed");
        if (!Path.Exists(cloneDir))
            throw Stop($"{cloneDir} is missing — remove the job, then add it again");
        var origin = await Run(["config", "--get-all", "remote.origin.url"]).ConfigureAwait(false);
        var urls = origin.Stdout.Split('\n').Where(line => line.Length > 0).ToArray();
        if (origin.Code != 0 || urls.Length != 1 || urls[0] != record.Url)
            throw Stop($"the record of \"{source}\" in {host.Paths.JobSourcesPath} is not valid");

        var fetched = await Run(["fetch", "--tags", "--force", "--prune", "--prune-tags", "--no-recurse-submodules", "origin"]).ConfigureAwait(false);
        if (fetched.Code != 0)
            throw Stop($"git fetch failed: {Shown(fetched.Stderr, record.Url)}");
        if (record.Ref is null)
        {
            var head = await Run(["remote", "set-head", "origin", "--auto"]).ConfigureAwait(false);
            if (head.Code != 0)
                throw Stop($"git remote set-head failed: {Shown(head.Stderr, record.Url)}");
        }
        var newSha = await SourceGit.FindRefAsync(git, cloneDir, record.Ref, ct).ConfigureAwait(false) ?? throw Stop($"cannot resolve \"{record.Ref ?? "HEAD"}\" in {source}");
        var oldShort = record.Sha[..12];
        if (newSha == record.Sha)
        {
            host.Say($"source \"{source}\" is up to date at {oldShort}");
            return;
        }
        var newShort = newSha[..12];

        var at = new DeclaredAt(SourceKit.ContextOf(host, source, cloneDir), record.Url, host.Now, host.Zone);
        var (dg, manifest, declaration) = await SourceGit.ReadDeclaredAsync(git, at, newSha, Prefix, ct).ConfigureAwait(false);
        PluginManifests.AssertManifestPin(PluginManifests.PinOf(manifest), newSha);
        var hash = JobDeclarations.DeclarationHash(dg);
        var same = hash == record.DeclarationHash;
        var known = record.Jobs.ToHashSet(StringComparer.Ordinal);
        var names = declaration.Jobs.Select(job => job.Name).ToImmutableArray();
        foreach (var job in names)
        {
            if (!known.Contains(job) && JobSupport.IsInTable(first.Config, job))
                throw Stop($"a job named \"{job}\" already exists");
        }
        await SourceUpdates.RefuseLiveJobsAsync(host, name, record.Jobs, ct).ConfigureAwait(false);
        SourceKit.RefuseMissingRequires(host, declaration.Requires, Prefix);
        var platform = host.Lifecycle.Platform;
        var resolver = SourceKit.Resolver(host, Prefix);
        var resolved = SourceBuilds.ResolveJobs(resolver, cloneDir, declaration.Jobs, platform);
        var build = declaration.Build is { } declared ? SourceBuilds.ResolveBuild(resolver, cloneDir, declared, Prefix, platform, verifyFile: false) : (ImmutableArray<string>?)null;
        var old = same ? Empty : await ReadOldBlockAsync(host, git, at, record.Sha, ct).ConfigureAwait(false);

        host.Say($"{source}: {oldShort} -> {newShort}");
        if (!same)
        {
            host.Say(
                SourceRequest.Format(
                    new RequestInput(source, resolved.Jobs, declaration.Credentials, declaration.Requires)
                    {
                        Url = record.Url,
                        Ref = record.Ref,
                        Sha = newSha,
                        Build = build,
                        ExistingState = SourceKit.StateFoldersOf(host, names.Where(job => !known.Contains(job))),
                    }
                )
            );
            foreach (var line in ChangedLines(old, declaration))
                host.Say(line);
        }
        if (!yes)
        {
            if (!host.Prompter.IsTerminal)
                throw Stop("consent needs a terminal — run this command in a terminal yourself, or give --yes");
            var question = same ? "Update to this commit? [y/N]" : "Apply these changes? [y/N]";
            if (!await Confirmations.StrictAsync(host.Prompter, question, ct).ConfigureAwait(false))
                throw Stop($"declined; source \"{source}\" stays at {oldShort}");
        }
        var changed = Stop("the source or the daemon config changed during the question — nothing was changed");
        if (SourceUpdates.StateKey(SourceKit.ReadState(host)) != SourceUpdates.StateKey(first))
            throw changed;

        var moved = false;
        var finished = false;
        var stays = $"source \"{source}\" stays at {oldShort} — the clone can hold build output of {newShort}";
        var outcome = new BlockWrite([], []);
        ImmutableArray<string> reset = [];
        var undo = new UndoList();
        using var interrupt = new InterruptScope(
            host,
            Prefix,
            () =>
            {
                var failures = undo.Run();
                if (finished || !moved)
                    return failures;
                return RestoreClone(git, cloneDir, record.Sha) is { } failed ? [.. failures, failed] : failures;
            },
            () => SourceRollback.CloneStays(host.Paths, source)
        );
        try
        {
            var status = await Run(["status", "--porcelain", "--untracked-files=no"]).ConfigureAwait(false);
            if (status.Code != 0)
                throw Stop($"git status failed: {SourceGit.FirstLine(status.Stderr)}");
            var current = (await Run(["rev-parse", "HEAD"]).ConfigureAwait(false)).Stdout.Trim();
            if (status.Stdout.Trim().Length > 0 || current != record.Sha)
            {
                moved = true;
                var restored = await CheckoutAsync(Run, record.Sha, force: true).ConfigureAwait(false);
                if (restored.Code != 0)
                    throw Stop($"git checkout failed: {SourceGit.FirstLine(restored.Stderr)}");
                host.Say($"discarded local changes in the clone of \"{source}\"");
            }
            moved = true;
            var switched = await CheckoutAsync(Run, newSha, force: false).ConfigureAwait(false);
            if (switched.Code != 0)
                throw Stop($"git checkout failed: {SourceGit.FirstLine(switched.Stderr)}");

            if (declaration.Build is { } words)
            {
                var argv = SourceBuilds.ResolveBuild(resolver, cloneDir, words, Prefix, platform);
                await AddSource.RunBuildAsync(host, argv, cloneDir, words, stays, ct).ConfigureAwait(false);
            }
            foreach (var (job, path) in resolved.InClone)
                SourceBuilds.InsideClone(cloneDir, path, $"job \"{job}\": \"argv\" must stay inside the repository", Prefix, platform);

            var tree = await SourceGit.TreeOfAsync(git, cloneDir, ct).ConfigureAwait(false);
            await JobSupport
                .WithConfigLockAsync(
                    host,
                    async () =>
                    {
                        var state = SourceKit.ReadState(host);
                        JobSupport.RequireMigrated(state.Config);
                        if (
                            !state.Registry.TryGetValue(source, out var stored)
                            || stored is not GitSourceRecord storedGit
                            || storedGit.Sha != record.Sha
                            || !storedGit.Jobs.SequenceEqual(record.Jobs)
                        )
                            throw changed;
                        foreach (var job in names)
                        {
                            if (!known.Contains(job) && JobSupport.IsInTable(state.Config, job))
                                throw Stop($"a job named \"{job}\" already exists");
                        }
                        var removed = record.Jobs.Where(job => !names.Contains(job)).ToArray();
                        foreach (var job in removed)
                            JobSupport.AssertNoLiveInstance(host, job);
                        if (removed.Length > 0)
                            await SourceUpdates.RefuseLiveJobsAsync(host, name, removed, ct).ConfigureAwait(false);
                        var marks = same
                            ? new SetupReset(record.Marks.SetupDone, [])
                            : SourceUpdates.ResetSetupOnSourceChange(record.Credentials, record.Marks.SetupDone, declaration.Credentials, declaration.Jobs);
                        reset = marks.Reset;
                        var next = same
                            ? record with { Sha = newSha }
                            : record with
                            {
                                Sha = newSha,
                                DeclarationHash = hash,
                                Jobs = names,
                                Credentials = declaration.Credentials,
                                Marks = record.Marks with { SetupDone = marks.SetupDone },
                            };
                        next = next with { Pin = new SourcePin("commit", newSha), Tree = tree };
                        UndoRecord[] restores = [RestoreFile.Snapshot(host.Paths.DaemonConfigPath), RestoreFile.Snapshot(host.Paths.JobSourcesPath)];
                        foreach (var restore in restores)
                            undo.Add(restore);
                        try
                        {
                            JobSupport.Guard(() =>
                            {
                                if (!same)
                                {
                                    undo.Write(() => outcome = SourceUpdates.WriteBlockEntries(host, state.Config, resolved.Jobs));
                                    foreach (var job in removed)
                                    {
                                        if (JobSupport.IsInTable(state.Config, job))
                                            undo.Write(() => ConfigStore.WriteJobEntry(host.Paths.DaemonConfigPath, job, null));
                                    }
                                    host.OnPhase(SourcePhase.EntriesWritten);
                                }
                                undo.Write(() =>
                                {
                                    JobSources.WriteSource(JobSourceRecords.PathsOf(host), source, next);
                                    undo.Disarm();
                                    finished = true;
                                });
                            });
                        }
                        catch (Exception failure) when (failure is not OutOfMemoryException && !interrupt.Stopping)
                        {
                            undo.Disarm();
                            SourceRollback.RollBack(failure, restores, host.Paths, source);
                        }
                        return 0;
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
        catch (Exception failure) when (moved && !finished && failure is not OutOfMemoryException)
        {
            GitResult back;
            try
            {
                back = await CheckoutAsync(Run, record.Sha, force: true).ConfigureAwait(false);
            }
            catch (Exception checkoutFailure) when (checkoutFailure is not OutOfMemoryException)
            {
                back = new GitResult(1, "", ErrorText.Describe(checkoutFailure));
            }
            var where = back.Code == 0
                ? $"the clone {cloneDir} is at {oldShort}"
                : $"git checkout of the old commit failed: {SourceGit.FirstLine(back.Stderr)} — the clone {cloneDir} is not at {oldShort}";
            if (back.Code != 0 || SourceRollback.IsRollbackFailure(failure))
                throw new DaemonCliException($"{ErrorText.Describe(failure)}; {where}");
            throw;
        }

        host.Say($"updated source \"{source}\" {oldShort} -> {newShort}");
        foreach (var line in outcome.Replaced)
            host.Say(line);
        foreach (var job in outcome.Created)
            host.Say($"next: dg job enable {job}");
        if (!same)
        {
            var before = JobDeclarations.DescribeCredentials(old.Jobs, old.Credentials).Select(credential => credential.Name).ToHashSet(StringComparer.Ordinal);
            var setup = new List<string>(reset);
            foreach (var credential in JobDeclarations.DescribeCredentials(declaration.Jobs, declaration.Credentials))
            {
                if (before.Contains(credential.Name))
                    continue;
                foreach (var job in credential.Jobs)
                {
                    if (!setup.Contains(job))
                        setup.Add(job);
                }
            }
            foreach (var job in setup)
                host.Say($"next: dg job setup {job}");
        }
    }

    private static string Shown(string stderr, string url) => SourceUrls.GitLine(stderr, url);

    private static ValueTask<GitResult> CheckoutAsync(Func<IReadOnlyList<string>, ValueTask<GitResult>> run, string sha, bool force)
    {
        if (!SourceGit.IsFullSha(sha))
            throw SourceUrls.Stop("git did not give a full commit id");
        return run(force ? ["checkout", "--force", "--detach", sha, "--"] : ["checkout", "--detach", sha, "--"]);
    }

    private static string? RestoreClone(GitContext git, string cloneDir, string sha)
    {
        try
        {
            var back = git.Processes.RunGitAsync(SourceGit.StartOf(git with { Terminal = false }, ["checkout", "--force", "--detach", sha, "--"], cloneDir), CancellationToken.None)
                .AsTask()
                .GetAwaiter()
                .GetResult();
            return back.Code == 0 ? null : $"git checkout of the old commit failed: {SourceGit.FirstLine(back.Stderr)} — the clone {cloneDir} is not at {sha[..12]}";
        }
        catch (Exception failure) when (failure is not OutOfMemoryException)
        {
            return $"git checkout of the old commit failed: {ErrorText.Describe(failure)} — the clone {cloneDir} is not at {sha[..12]}";
        }
    }

    private static async Task<Declaration> ReadOldBlockAsync(JobHost host, GitContext git, DeclaredAt at, string sha, CancellationToken ct)
    {
        try
        {
            return (await SourceGit.ReadDeclaredAsync(git, at, sha, Prefix, ct).ConfigureAwait(false)).Declaration;
        }
        catch (DaemonCliException)
        {
            host.Say("could not read the old declaration; showing the full block");
            return Empty;
        }
    }

    private static string List(IEnumerable<string> items, string separator)
    {
        var parts = items.Select(SourceRequest.Quote).ToArray();
        return parts.Length == 0 ? "(none)" : string.Join(separator, parts);
    }

    private static string Render(JsValue? value) =>
        value switch
        {
            null => "(none)",
            { Kind: JsKind.Array } => List(value.Items.Select(item => JobSupport.JsText(item)), " "),
            _ => SourceRequest.Show(value),
        };

    private static Dictionary<string, ImmutableArray<string>> CredentialMap(Declaration declared)
    {
        var map = new Dictionary<string, ImmutableArray<string>>(StringComparer.Ordinal);
        foreach (var credential in JobDeclarations.DescribeCredentials(declared.Jobs, declared.Credentials))
            map[credential.Name] = SourceRequest.CredentialLines(credential);
        return map;
    }

    public static IReadOnlyList<string> ChangedLines(Declaration old, Declaration next)
    {
        ArgumentNullException.ThrowIfNull(old);
        ArgumentNullException.ThrowIfNull(next);
        var lines = new List<string>();
        var before = old.Jobs.ToDictionary(job => job.Name, job => job.Entry, StringComparer.Ordinal);
        var after = next.Jobs.Select(job => job.Name).ToHashSet(StringComparer.Ordinal);
        foreach (var (name, entry) in next.Jobs)
        {
            if (!before.TryGetValue(name, out var was))
            {
                lines.Add($"new job {name}");
                continue;
            }
            var keys = new List<string>();
            foreach (var key in was.Properties.Select(pair => pair.Key).Concat(entry.Properties.Select(pair => pair.Key)))
            {
                if (!keys.Contains(key))
                    keys.Add(key);
            }
            foreach (var key in keys)
            {
                was.TryGetProperty(key, out var a);
                entry.TryGetProperty(key, out var b);
                if (!SourceUpdates.SameValue(a, b))
                    lines.Add($"changed job {name}.{key}: {Render(a)} -> {Render(b)}");
            }
        }
        foreach (var (name, _) in old.Jobs)
        {
            if (!after.Contains(name))
                lines.Add($"removed job {name}");
        }
        if (!old.Requires.SequenceEqual(next.Requires))
            lines.Add($"changed requires: {List(old.Requires, ", ")} -> {List(next.Requires, ", ")}");
        if (!SameBuild(old.Build, next.Build))
            lines.Add($"changed build: {List(old.Build ?? [], " ")} -> {List(next.Build ?? [], " ")}");
        var wasMap = CredentialMap(old);
        var nowMap = CredentialMap(next);
        foreach (var name in wasMap.Keys.Concat(nowMap.Keys).Distinct(StringComparer.Ordinal))
        {
            var oldLines = wasMap.GetValueOrDefault(name);
            var newLines = nowMap.GetValueOrDefault(name);
            if (!oldLines.IsDefault && !newLines.IsDefault && oldLines.SequenceEqual(newLines))
                continue;
            lines.Add($"changed credential {Sanitize.Apply(name)}");
            foreach (var line in oldLines.IsDefault ? [] : oldLines)
                lines.Add($"  was: {line}");
            foreach (var line in newLines.IsDefault ? [] : newLines)
                lines.Add($"  now: {line}");
        }
        return lines;
    }

    private static bool SameBuild(ImmutableArray<string>? a, ImmutableArray<string>? b) =>
        a is null ? b is null : b is not null && a.Value.SequenceEqual(b.Value);

    public static async Task LocalAsync(JobHost host, string name, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(host);
        if (File.Exists(host.Paths.DaemonConfigPath))
            await JobSupport.EnsureMigratedAsync(host, ct).ConfigureAwait(false);
        var first = SourceKit.ReadState(host);
        if (JobSources.FindRecordByJob(first.Registry, name) is not { Record: PathSourceRecord { DeclarationHash: not null } record } found)
            throw JobVerbs.NotFound(name);
        var source = found.Source;
        if (!Path.Exists(record.Path))
            throw Stop($"no folder at {record.Path}");
        var (dg, manifest, declaration) = AddLocal.ReadFolderDeclared(host, source, record.Path, Prefix);
        var known = record.Jobs.ToHashSet(StringComparer.Ordinal);
        var names = declaration.Jobs.Select(job => job.Name).ToImmutableArray();
        void Clash(JsValue config)
        {
            foreach (var job in names)
            {
                if (!known.Contains(job) && JobSupport.IsInTable(config, job))
                    throw Stop($"a job named \"{job}\" already exists");
            }
        }
        Clash(first.Config);
        SourceKit.RefuseMissingRequires(host, declaration.Requires, Prefix);
        var platform = host.Lifecycle.Platform;
        var resolver = SourceKit.Resolver(host, Prefix);
        var resolved = SourceBuilds.ResolveJobs(resolver, record.Path, declaration.Jobs, platform);
        if (declaration.Build is { } declared)
            SourceBuilds.ResolveBuild(resolver, record.Path, declared, Prefix, platform, verifyFile: false);
        foreach (var (job, path) in resolved.InClone)
            SourceBuilds.InsideClone(record.Path, path, $"job \"{job}\": \"argv\" must stay inside the repository or folder", Prefix, platform);
        var before = JobDeclarations.DescribeCredentials(SourceUpdates.DeclaredJobsOf(first.Config, record.Jobs), record.Credentials);
        var removed = record.Jobs.Where(job => !names.Contains(job)).ToArray();
        var marks = SourceUpdates.ResetSetupOnSourceChange(record.Credentials, record.Marks.SetupDone, declaration.Credentials, declaration.Jobs);
        var next = AddLocal.WithManifestPin(
            record with
            {
                DeclarationHash = JobDeclarations.DeclarationHash(dg),
                Jobs = names,
                Credentials = declaration.Credentials,
                Marks = record.Marks with { SetupDone = marks.SetupDone },
            },
            manifest
        );
        var outcome = new BlockWrite([], []);
        await JobSupport
            .WithConfigLockAsync(
                host,
                async () =>
                {
                    var state = SourceKit.ReadState(host);
                    JobSupport.RequireMigrated(state.Config);
                    if (!state.Registry.TryGetValue(source, out var stored) || stored is not PathSourceRecord storedPath || !storedPath.Jobs.SequenceEqual(record.Jobs))
                        throw Stop("the source or the daemon config changed — nothing was changed");
                    Clash(state.Config);
                    foreach (var job in removed)
                        JobSupport.AssertNoLiveInstance(host, job);
                    if (removed.Length > 0)
                        await SourceUpdates.RefuseLiveJobsAsync(host, name, removed, ct).ConfigureAwait(false);
                    UndoRecord[] restores = [RestoreFile.Snapshot(host.Paths.DaemonConfigPath), RestoreFile.Snapshot(host.Paths.JobSourcesPath)];
                    try
                    {
                        JobSupport.Guard(() =>
                        {
                            outcome = SourceUpdates.WriteBlockEntries(host, state.Config, resolved.Jobs);
                            foreach (var job in removed)
                            {
                                if (JobSupport.IsInTable(state.Config, job))
                                    ConfigStore.WriteJobEntry(host.Paths.DaemonConfigPath, job, null);
                            }
                            JobSources.WriteSource(JobSourceRecords.PathsOf(host), source, next);
                        });
                    }
                    catch (Exception failure) when (failure is not OutOfMemoryException)
                    {
                        SourceRollback.RollBack(failure, restores, host.Paths, source, "");
                    }
                    return 0;
                },
                ct
            )
            .ConfigureAwait(false);

        AddLocal.Say(host, $"updated source \"{source}\" at {record.Path}");
        foreach (var line in outcome.Replaced)
            AddLocal.Say(host, line);
        foreach (var job in outcome.Created)
            AddLocal.Say(host, $"next: dg job enable {job}");
        foreach (var job in marks.Reset)
            AddLocal.Say(host, $"next: dg job setup {job}");
        if (declaration.Build is { } build)
            AddLocal.Say(host, $"build was not run — run {string.Join(' ', build)} yourself in {record.Path}");
        var was = before.ToDictionary(credential => credential.Name, SourceRequest.CredentialLines, StringComparer.Ordinal);
        foreach (var credential in JobDeclarations.DescribeCredentials(declaration.Jobs, declaration.Credentials))
        {
            var lines = SourceRequest.CredentialLines(credential);
            if (!(was.TryGetValue(credential.Name, out var old) && old.SequenceEqual(lines)))
                AddLocal.Say(host, $"changed {lines[0]}");
        }
        Dictionary<string, string>? states;
        try
        {
            states = await JobSupport.LiveJobStatesAsync(host, ct).ConfigureAwait(false);
        }
        catch (Exception failure) when (failure is not OutOfMemoryException and not OperationCanceledException)
        {
            states = null;
        }
        foreach (var job in names)
        {
            var active = states is not null && states.TryGetValue(job, out var state) && JobSupport.IsActive(state);
            if (active && outcome.Replaced.Any(line => line.StartsWith($"replaced {job}.", StringComparison.Ordinal)))
                AddLocal.Say(host, $"next: dg job restart {job}");
        }
    }
}
