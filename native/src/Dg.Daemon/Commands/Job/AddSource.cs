using System.Collections.Immutable;
using Dg.Core.Daemon;
using Dg.Core.Json;
using Dg.Core.Process;
using Dg.Daemon.Jobs;

namespace Dg.Daemon.Commands.Job;

/// <summary>The positional source of job add: the argument, the words after it and the entry flags the command line set.</summary>
public sealed record SourceArgument(string Argument, ImmutableArray<string> Rest, ImmutableArray<string> OwnedFlags, string? Name, bool Yes)
{
    private bool PrintMembers(System.Text.StringBuilder builder)
    {
        builder.Append("Argument = ").Append(SourceUrls.DisplayUrl(Argument)).Append(", Name = ").Append(Name).Append(", Yes = ").Append(Yes);
        return true;
    }
}

/// <summary>addGit of job-source.ts: clone, resolve, show, approve, build, commit, with an undo list for each interrupt.</summary>
public static class AddSource
{
    public static async Task RunAsync(JobHost host, SourceArgument given, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(host);
        ArgumentNullException.ThrowIfNull(given);
        SourceUrls.RefuseCredentials(given.Argument);
        if (given.OwnedFlags.Length > 0)
            throw SourceUrls.Stop("the repository declares this in its \"dg\" block");
        if (given.Rest.Length > 0)
            throw SourceUrls.Stop("a URL takes no command after --");
        var (url, reference) = SourceUrls.Split(given.Argument);
        if (url.StartsWith('-') || reference?.StartsWith('-') == true)
            throw SourceUrls.Stop("a URL or a ref cannot start with \"-\"");
        var source = SourceUrls.NameOf(url, given.Name);
        var (config, registry) = SourceKit.ReadState(host);
        if (registry.TryGetValue(source, out var existing))
            throw SourceKit.AlreadyAdded(source, existing);
        JobEntryFlags.AssertPrefixFree(source, config, registry.Keys, SourceKit.AddPrefix);
        var cloneDir = JobNames.JobSourceDir(host.Paths.JobsDir, source);
        if (Path.Exists(cloneDir) || new FileInfo(cloneDir).LinkTarget is not null)
            throw SourceUrls.Stop($"{cloneDir} already exists — remove it, then run the command again");
        if (SourceKit.Which(host, "git") is null)
            throw SourceUrls.Stop("git is not installed");

        var undo = new UndoList();
        using var interrupt = new InterruptScope(host, SourceKit.AddPrefix, undo, () => Path.Exists(cloneDir) ? SourceRollback.CloneStays(host.Paths, source) : "");
        var madeClone = false;
        var keepClone = false;
        var finished = false;
        try
        {
            Dg.Core.Files.PrivateFile.EnsureDirectory(host.Paths.JobsDir);
            if (Path.Exists(cloneDir))
                throw SourceUrls.Stop($"{cloneDir} already exists — remove it, then run the command again");
            try
            {
                Dg.Core.Files.PrivateFile.CreateNewDirectory(cloneDir);
            }
            catch (Dg.Core.Files.DirectoryExistsException)
            {
                throw SourceUrls.Stop($"{cloneDir} already exists — remove it, then run the command again");
            }
            madeClone = true;
            undo.Add(new RemoveTree(host.Paths.JobsDir, cloneDir));
            var git = SourceKit.GitContextOf(host);
            host.OnPhase(SourcePhase.Clone);
            var clone = await SourceGit.RunAsync(git, ["clone", "--quiet", "--no-recurse-submodules", "--", url, cloneDir], null, ct).ConfigureAwait(false);
            if (clone.Code != 0)
                throw SourceUrls.Stop($"git clone failed: {SourceUrls.GitLine(clone.Stderr, url)}");
            var sha = await SourceGit.ResolveRefAsync(git, cloneDir, reference, url, ct).ConfigureAwait(false);
            var checkout = await SourceGit.RunAsync(git, ["checkout", "--detach", sha, "--"], cloneDir, ct).ConfigureAwait(false);
            if (checkout.Code != 0)
                throw SourceUrls.Stop($"git checkout failed: {SourceGit.FirstLine(checkout.Stderr)}");
            var head = (await SourceGit.RunAsync(git, ["rev-parse", "HEAD"], cloneDir, ct).ConfigureAwait(false)).Stdout.Trim();
            if (!SourceGit.IsFullSha(head))
                throw SourceUrls.Stop("git did not give a full commit id");

            var at = new DeclaredAt(SourceKit.ContextOf(host, source, cloneDir), url, host.Now, host.Zone);
            var (dg, manifest, declaration) = await SourceGit.ReadDeclaredAsync(git, at, head, SourceKit.AddPrefix, ct).ConfigureAwait(false);
            foreach (var (name, _) in declaration.Jobs)
            {
                if (JobSupport.IsInTable(config, name))
                    throw SourceUrls.Stop($"a job named \"{name}\" already exists");
            }
            SourceKit.RefuseMissingRequires(host, declaration.Requires, SourceKit.AddPrefix);
            var platform = host.Lifecycle.Platform;
            var resolver = SourceKit.Resolver(host, SourceKit.AddPrefix);
            var resolved = SourceBuilds.ResolveJobs(resolver, cloneDir, declaration.Jobs, platform);
            var build = declaration.Build is { } declared ? SourceBuilds.ResolveBuild(resolver, cloneDir, declared, SourceKit.AddPrefix, platform) : (ImmutableArray<string>?)null;

            host.Say(
                SourceRequest.Format(
                    new RequestInput(source, resolved.Jobs, declaration.Credentials, declaration.Requires)
                    {
                        Url = url,
                        Ref = reference,
                        Sha = head,
                        Build = build,
                        ExistingState = SourceKit.StateFoldersOf(host, resolved.Jobs.Select(job => job.Name)),
                    }
                )
            );
            if (!given.Yes)
            {
                if (!host.Prompter.IsTerminal)
                    throw SourceUrls.Stop("consent needs a terminal — run this command in a terminal yourself, or give --yes");
                if (!await Confirmations.StrictAsync(host.Prompter, SourceKit.ConsentQuestion, ct).ConfigureAwait(false))
                    throw SourceUrls.Stop("declined; nothing was added");
            }

            if (build is { } argv && declaration.Build is { } words)
                await RunBuildAsync(host, argv, cloneDir, words, "", ct).ConfigureAwait(false);
            foreach (var (name, path) in resolved.InClone)
                SourceBuilds.InsideClone(cloneDir, path, $"job \"{name}\": \"argv\" must stay inside the repository", SourceKit.AddPrefix, platform);

            await JobSupport.EnsureMigratedAsync(host, ct).ConfigureAwait(false);
            var pin = PluginManifests.PinOf(manifest);
            PluginManifests.AssertManifestPin(pin, head);
            var tree = await SourceGit.TreeOfAsync(git, cloneDir, ct).ConfigureAwait(false);
            var record = new GitSourceRecord(
                url,
                reference,
                head,
                [.. resolved.Jobs.Select(job => job.Name)],
                JobDeclarations.DeclarationHash(dg),
                declaration.Credentials,
                new SourcePin("commit", head),
                tree,
                SourceMarks.None
            );
            try
            {
                await JobSupport
                    .WithConfigLockAsync(
                        host,
                        () =>
                        {
                            SourceKit.CommitToDisk(host, source, record, resolved.Jobs, undo);
                            return ValueTask.FromResult(0);
                        },
                        ct
                    )
                    .ConfigureAwait(false);
            }
            catch (Exception failure) when (SourceRollback.IsRollbackFailure(failure))
            {
                keepClone = true;
                throw;
            }
            if (interrupt.Stopping)
            {
                await interrupt.Exited.ConfigureAwait(false);
                return;
            }
            finished = true;

            host.Say($"added jobs from \"{source}\" at {head[..12]}: {string.Join(", ", record.Jobs)}");
            foreach (var name in record.Jobs)
                host.Say($"next: dg job enable {name}");
            SayEnvFiles(host, resolved.Jobs);
        }
        catch when (interrupt.Stopping)
        {
            await interrupt.Exited.ConfigureAwait(false);
            throw;
        }
        finally
        {
            if (!finished && !keepClone && madeClone && !interrupt.Stopping)
            {
                try
                {
                    SourceRollback.RemoveInside(host.Paths.JobsDir, cloneDir);
                }
                catch (Exception failure) when (failure is not OutOfMemoryException)
                {
                    host.Warn($"warning: could not remove {cloneDir}: {ErrorText.Describe(failure)}");
                }
            }
        }
    }

    public static async Task RunBuildAsync(JobHost host, IReadOnlyList<string> argv, string cwd, IReadOnlyList<string> words, string stays, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(host);
        host.OnPhase(SourcePhase.Build);
        int code;
        try
        {
            code = await host.SourceProcesses.RunBuildAsync(SourceKit.BuildStart(host, argv, cwd), ct).ConfigureAwait(false);
        }
        catch (Exception failure) when (failure is System.ComponentModel.Win32Exception or InvalidOperationException or IOException or ProcessLaunchException)
        {
            throw SourceUrls.Stop(stays.Length == 0 ? $"build did not start: {words[0]}" : $"build did not start: {words[0]}; {stays}", stays.Length == 0 ? SourceKit.AddPrefix : SourceKit.UpdatePrefix);
        }
        if (code != 0)
            throw stays.Length == 0
                ? SourceUrls.Stop($"build failed (exit {code}): {string.Join(' ', words)}")
                : SourceUrls.Stop($"build failed (exit {code}); {stays}", SourceKit.UpdatePrefix);
    }

    public static void SayEnvFiles(JobHost host, ImmutableArray<DeclaredJob> jobs)
    {
        ArgumentNullException.ThrowIfNull(host);
        foreach (var (name, entry) in jobs)
        {
            if (entry.TryGetProperty("envFile", out var file) && file is { Kind: JsKind.String } && !Path.Exists(file.AsString()))
                host.Say(Sanitize.Apply($"next: create {file.AsString()} with mode 600 before you start {name}"));
        }
    }
}
