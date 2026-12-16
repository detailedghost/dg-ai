using Dg.Core.Paths;
using System.Collections.Immutable;
using System.Globalization;
using System.Text;
using Dg.Core.Credentials;
using Dg.Core.Daemon;
using Dg.Core.Json;
using Dg.Core.Redact;
using Dg.Daemon.Config;
using Dg.Daemon.Credentials;
using Dg.Daemon.Errors;
using Dg.Daemon.Jobs;
using Dg.Daemon.Store;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Commands.Job;

/// <summary>A credential ready to store; ToString prints no value.</summary>
public sealed record PendingCredential(string Name, string Full, Secret Value, JsValue Meta);

/// <summary>commands/job-setup.ts: the enable wizard and the setup verb.</summary>
public static class Setup
{
    private const string CreatedBy = "dg job setup";
    private const int SetupLimitKib = 128;
    private const int SetupLimitBytes = SetupLimitKib * 1024;
    private const int GroupAndWorldBits = 0x3F;
    private const string AdoptionQuestion = "This job can read these credentials. Continue? [y/N]";
    private const string ServiceLabel = "AWS Secrets Manager";
    private const string SourceType = "aws-secretsmanager";

    private sealed record Loaded(
        string Name,
        string Prefix,
        ImmutableArray<string> Credentials,
        ImmutableArray<DeclaredCredential> Details,
        string RecordKey,
        bool Accepted,
        bool Done
    );

    private sealed record Item(string Name, string Full, DeclaredCredential Detail, SecretSource? Source, string State, string? UpdatedAt, string? ExpiresAt, JsValue Meta);

    private sealed record Ctx(JobHost Host, string Verb, Loaded Job, JobCredentialClient Client, JobCredentialStatus Status, ImmutableArray<Item> Items);

    private sealed class FetchFailure(string message) : Exception(message);

    private static DaemonCliException Fail(string message) => new(message);

    public static async Task RunEnableWizardAsync(JobHost host, string name, string? setup, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(host);
        var text = setup is null ? null : await ReadSetupTextAsync(host, setup, ct).ConfigureAwait(false);
        var (job, client) = await OpenAsync(host, name, "enable", ct).ConfigureAwait(false);
        IReadOnlyDictionary<string, SetupAnswer> answers = new Dictionary<string, SetupAnswer>(StringComparer.Ordinal);
        if (text is not null)
        {
            var parsed = SetupAnswers.Parse(text, name, job.Credentials);
            if (!parsed.IsOk)
                throw Fail(parsed.Error!);
            answers = parsed.Value;
        }
        var ctx = await LoadAsync(host, job, client, "enable", ct).ConfigureAwait(false);
        var contexts = ctx.Items.Select(item => new AnswerContext(item.Name, item.Detail.Required, item.Source is not null, item.State)).ToArray();
        if (SetupAnswers.Check(answers, contexts) is { } wrong)
            throw Fail(wrong);
        await AdoptAsync(ctx, ct).ConfigureAwait(false);
        var pendings = await CollectEnableAsync(ctx, answers, ct).ConfigureAwait(false);
        var stored = await StoreAsync(ctx, pendings, grant: true, ct).ConfigureAwait(false);
        await CommitAsync(ctx, stored, enable: true, ct).ConfigureAwait(false);
        if (stored.Count > 0)
            host.Say($"stored {string.Join(", ", stored)}");
    }

    public static async Task RunSetupAsync(JobHost host, string name, bool refresh, bool rotateToken, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(host);
        if (refresh && rotateToken)
            throw Fail("job setup: give --refresh alone");
        var asks = !refresh && !rotateToken;
        if (asks && !host.IsTerminal())
            throw Fail("job setup: this command asks questions — run it in a terminal, or use dg job enable --setup <file>");
        RefuseNoCredential(host, name);
        var (job, client) = await OpenAsync(host, name, "setup", ct).ConfigureAwait(false);
        var ctx = await LoadAsync(host, job, client, "setup", ct).ConfigureAwait(false);
        await AdoptAsync(ctx, ct).ConfigureAwait(false);
        if (rotateToken)
        {
            if (ctx.Status.Grant == "missing")
                throw Fail($"job setup: job \"{name}\" has no token to rotate — run dg job enable {name}");
            await client.RotateGrantAsync(ct).ConfigureAwait(false);
            host.Say($"rotated the token of the prefix {ctx.Job.Prefix}/");
            await NextLinesAsync(ctx, ct).ConfigureAwait(false);
            return;
        }
        if (refresh)
        {
            await RefreshAsync(ctx, ct).ConfigureAwait(false);
            return;
        }
        var pendings = await CollectSetupAsync(ctx, ct).ConfigureAwait(false);
        var stored = await StoreAsync(ctx, pendings, grant: pendings.Count > 0, ct).ConfigureAwait(false);
        if (stored.Count > 0 || ctx.Items.Any(item => item.State == "missing"))
            await CommitAsync(ctx, stored, enable: false, ct).ConfigureAwait(false);
        if (stored.Count == 0)
            return;
        host.Say($"stored {string.Join(", ", stored)}");
        await NextLinesAsync(ctx, ct).ConfigureAwait(false);
    }

    private static async Task<string> ReadSetupTextAsync(JobHost host, string spec, CancellationToken ct) =>
        spec == "-" ? await ReadStreamAsync(host, ct).ConfigureAwait(false) : ReadFileLimited(spec);

    private static async Task<string> ReadStreamAsync(JobHost host, CancellationToken ct)
    {
        using var stream = host.Stdin();
        using var buffer = new MemoryStream();
        var chunk = new byte[16 * 1024];
        int read;
        while ((read = await stream.ReadAsync(chunk, ct).ConfigureAwait(false)) > 0)
        {
            if (buffer.Length + read > SetupLimitBytes)
                throw Fail($"--setup input is larger than {SetupLimitKib} KiB");
            buffer.Write(chunk, 0, read);
        }
        return new UTF8Encoding(false).GetString(buffer.GetBuffer(), 0, (int)buffer.Length);
    }

    private static string ReadFileLimited(string path)
    {
        var shown = Sanitize.Apply(path);
        FileReadOutcome outcome;
        byte[] bytes;
        int mode;
        try
        {
            outcome = RegularFileRead.TryRead(path, SetupLimitBytes, out bytes, out mode);
        }
        catch (Exception failure) when (failure is IOException or UnauthorizedAccessException)
        {
            throw Fail($"--setup: cannot read {shown}");
        }
        if (outcome == FileReadOutcome.Missing)
            throw Fail($"--setup: cannot read {shown}");
        if (outcome == FileReadOutcome.NotRegular)
            throw Fail($"--setup file is not a regular file: {shown}");
        if (!OperatingSystem.IsWindows() && (mode & GroupAndWorldBits) != 0)
            throw Fail($"--setup file {shown} is readable by other users; run chmod 600 on it");
        if (outcome == FileReadOutcome.TooLarge)
            throw Fail($"--setup input is larger than {SetupLimitKib} KiB");
        return new UTF8Encoding(false).GetString(bytes);
    }

    private static JsValue? ReadEntry(JobHost host, string name)
    {
        if (!File.Exists(host.Paths.DaemonConfigPath))
            return null;
        var config = JobSupport.ReadTable(host);
        if (!JobSupport.IsInTable(config, name))
            return null;
        var entry = JobVerbs.TableEntryOrNull(config, name);
        return JsRecords.IsRecord(entry) ? entry : null;
    }

    private static void RefuseNoCredential(JobHost host, string name)
    {
        if (ReadEntry(host, name) is { } entry && !(entry.TryGetProperty("credentials", out var listed) && listed is { Kind: JsKind.Array } && listed.Items.Count > 0))
            throw Fail($"job setup: job \"{name}\" lists no credential");
    }

    private static Loaded LoadJob(JobHost host, string name, string verb)
    {
        var config = JobSupport.ReadTable(host);
        JobSupport.RequireMigrated(config);
        var entry = ReadEntry(host, name) ?? throw Fail($"no job named \"{name}\"");
        var parsed = JobConfig.ParseJobEntry(name, entry, host.Now, host.Zone);
        if (parsed is RejectedJob rejected)
            throw Fail($"job {verb}: job \"{name}\" is not valid: {rejected.Error}");
        var accepted = ((AParsedJob)parsed).Entry;
        if (accepted.Credentials.Length == 0)
            throw Fail($"job {verb}: job \"{name}\" lists no credential");
        if (accepted.Grant is null)
            throw Fail($"job {verb}: job \"{name}\" has no credential prefix");
        var found = JobSources.FindMarkRecord(JobSupport.Guard(() => JobSources.ReadSourceRecords(JobSourceRecords.PathsOf(host))), name);
        var stored = found?.Record switch
        {
            GitSourceRecord git => git.Credentials,
            PathSourceRecord path => path.Credentials,
            _ => JsRecords.Object([]),
        };
        var withCredentials = SourceBuilds.With(entry, "credentials", JsRecords.Strings(accepted.Credentials));
        return new Loaded(
            name,
            accepted.Grant,
            accepted.Credentials,
            JobDeclarations.DescribeCredentials([new DeclaredJob(name, withCredentials)], stored),
            found?.Source ?? name,
            found?.Record.Marks.PrefixAccepted == true,
            found?.Record.Marks.SetupDone?.Contains(name) == true
        );
    }

    private static SecretSource? ToSource(JsValue? raw)
    {
        if (raw is not { Kind: JsKind.Object } || Text(raw, "type") != SourceType)
            return null;
        if (Text(raw, "secretId") is not { } secretId || Text(raw, "region") is not { } region)
            return null;
        return new SecretSource
        {
            SecretId = secretId,
            Region = region,
            Key = Text(raw, "key"),
            Profile = Text(raw, "profile"),
        };
    }

    private static string? Text(JsValue owner, string key) => owner.TryGetProperty(key, out var value) && value is { Kind: JsKind.String } ? value.AsString() : null;

    private static ImmutableArray<Item> ItemsOf(JobHost host, Loaded job, JobCredentialStatus status)
    {
        var items = ImmutableArray.CreateBuilder<Item>();
        foreach (var detail in job.Details)
        {
            var full = $"{job.Prefix}/{detail.Name}".ToLowerInvariant();
            var held = status.Credentials.FirstOrDefault(entry => entry.Name.ToLowerInvariant() == full);
            var expiresAt = held is null ? null : Text(held.Meta, "expiresAt");
            var expired =
                expiresAt is not null
                && DateTimeOffset.TryParse(expiresAt, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var expiry)
                && expiry < host.Now;
            items.Add(
                new Item(
                    detail.Name,
                    full,
                    detail,
                    ToSource(detail.Source),
                    held is null ? "missing" : expired ? "expired" : "stored",
                    held?.UpdatedAt,
                    expiresAt,
                    held?.Meta ?? JsRecords.Object([])
                )
            );
        }
        return items.ToImmutable();
    }

    private static async Task<(Loaded Job, JobCredentialClient Client)> OpenAsync(JobHost host, string name, string verb, CancellationToken ct)
    {
        await JobSupport.AssertDaemonAnswersAsync(host, name, ct).ConfigureAwait(false);
        if (File.Exists(host.Paths.DaemonConfigPath))
            await JobSupport.EnsureMigratedAsync(host, ct).ConfigureAwait(false);
        var job = LoadJob(host, name, verb);
        return (job, new JobCredentialClient(host.Paths, name, host.Loopback));
    }

    private static async Task<Ctx> LoadAsync(JobHost host, Loaded job, JobCredentialClient client, string verb, CancellationToken ct)
    {
        if (await JobSupport.FindLiveAsync(host, ct).ConfigureAwait(false) is null)
        {
            try
            {
                await StartVerb.StartAsync(host.Lifecycle, ct).ConfigureAwait(false);
            }
            catch (Exception failure) when (failure is not DaemonCliException and not OutOfMemoryException and not OperationCanceledException)
            {
                throw Fail(ErrorText.Describe(failure));
            }
        }
        var status = await client.StatusAsync(ct).ConfigureAwait(false);
        return new Ctx(host, verb, job, client, status, ItemsOf(host, job, status));
    }

    private static async Task AdoptAsync(Ctx ctx, CancellationToken ct)
    {
        var (host, verb, job, _, status, _) = ctx;
        if (job.Accepted)
            return;
        if (status.Grant == "missing" && status.Credentials.Length == 0)
            return;
        if (!host.IsTerminal())
            throw Fail($"job {verb}: the prefix {job.Prefix}/ holds credentials — run this command in a terminal one time");
        var names = string.Join(", ", status.Credentials.Select(entry => Sanitize.Apply(entry.Name)));
        host.Warn($"credentials below {Sanitize.Apply(job.Prefix)}/: {(names.Length == 0 ? "none" : names)}");
        if (!await Confirmations.QuestionAsync(host.Prompter, AdoptionQuestion, ct).ConfigureAwait(false))
            throw Fail($"job {verb}: declined; nothing was stored");
        await MarkAsync(host, job.Name, prefixAccepted: true, null, ct).ConfigureAwait(false);
    }

    private static ValueTask<int> MarkAsync(JobHost host, string job, bool prefixAccepted, string? setupDone, CancellationToken ct) =>
        JobSupport.WithConfigLockAsync(
            host,
            () =>
            {
                JobSupport.Guard(() => JobSources.UpdateMarks(JobSourceRecords.PathsOf(host), job, prefixAccepted, setupDone));
                return ValueTask.FromResult(0);
            },
            ct
        );

    private static string FailureOf(SecretFetchResult result, Item item, SecretSource source)
    {
        var name = Sanitize.Apply(item.Name);
        return result.Kind switch
        {
            SecretFetchKind.NotInstalled => $"job setup: aws is not installed — it is necessary for {name}",
            SecretFetchKind.NoText => $"job setup: the secret of {name} has no text value",
            SecretFetchKind.InvalidJson => $"job setup: the secret of {name} is not JSON",
            SecretFetchKind.NoKey => $"job setup: the secret has no key \"{Sanitize.Apply(source.Key ?? "")}\"",
            _ => $"job setup: aws failed for {name}: {(result.Detail.Length == 0 ? KindText(result.Kind) : result.Detail)}\nhint: aws sso login{(source.Profile is null ? "" : $" --profile {Sanitize.Apply(source.Profile)}")}",
        };
    }

    private static string KindText(SecretFetchKind kind) =>
        kind switch
        {
            SecretFetchKind.Timeout => "timeout",
            _ => "failed",
        };

    private static async Task<Secret> FetchForAsync(Ctx ctx, Item item, SecretSource source, string? profile, CancellationToken ct)
    {
        var effective = profile is null ? source : source with { Profile = profile };
        ctx.Host.Warn($"fetching {Sanitize.Apply(item.Name)} from {ServiceLabel}");
        var env = new Dictionary<string, string>(ProcessEnvironment.Comparer);
        foreach (var (key, value) in ctx.Host.Lifecycle.Env)
        {
            if (value is not null)
                env[key] = value;
        }
        var result = await SecretSources.FetchAsync(effective, env, null, TimeSpan.FromMilliseconds(SecretSources.FetchTimeoutMs), ct).ConfigureAwait(false);
        return result.Ok && result.Value is { } fetched ? fetched : throw new FetchFailure(FailureOf(result, item, effective));
    }

    private static PendingCredential Pending(Item item, Secret value, JsValue meta, string? expiresAt = null, string? provider = null)
    {
        SecretRegistry.Default.Note(value.Reveal());
        var all = new List<KeyValuePair<string, JsValue>>(meta.Properties);
        Put(all, "expiresAt", expiresAt);
        Put(all, "createdBy", CreatedBy);
        Put(all, "provider", provider);
        var merged = JsRecords.Object(all);
        var problem = PwExtCredentialFormat.ValidateCredentialValue(JsRecords.String(value.Reveal())) is { IsOk: false } bad
            ? bad.Error
            : PwExtCredentialFormat.ValidateCredentialMeta(merged) is { IsOk: false } badMeta
                ? badMeta.Error
                : null;
        if (problem is not null)
            throw Fail($"job setup: {Sanitize.Apply(item.Name)}: {problem}");
        return new PendingCredential(item.Name, item.Full, value, merged);
    }

    private static void Put(List<KeyValuePair<string, JsValue>> properties, string key, string? value)
    {
        if (value is null)
            return;
        var at = properties.FindIndex(pair => pair.Key == key);
        if (at >= 0)
            properties[at] = new(key, JsRecords.String(value));
        else
            properties.Add(new(key, JsRecords.String(value)));
    }

    private static async Task<JsValue> AskMetaAsync(Ctx ctx, Item item, JsValue? given, CancellationToken ct)
    {
        var meta = new List<KeyValuePair<string, JsValue>>(given?.Properties ?? []);
        foreach (var (key, entry) in item.Detail.Meta.Properties)
        {
            if (meta.Exists(pair => pair.Key == key))
                continue;
            var answer = "";
            var fallback = Text(entry, "default");
            if (given is null && ctx.Host.IsTerminal())
            {
                var shown = fallback is null ? "" : $" [{Sanitize.Apply(fallback)}]";
                answer = ((await ctx.Host.Prompter.ReadLineAsync($"{Sanitize.Apply(Text(entry, "prompt") ?? "")}{shown}: ", ct).ConfigureAwait(false)) ?? "").Trim();
            }
            var text = answer.Length == 0 ? fallback : answer;
            if (text is not null)
                meta.Add(new(key, JsRecords.String(text)));
        }
        return JsRecords.Object(meta);
    }

    private static async Task<Secret?> PromptValueAsync(Ctx ctx, Item item, CancellationToken ct)
    {
        while (true)
        {
            var value = await ctx.Host.Prompter.PromptHiddenAsync($"{Sanitize.Apply(item.Detail.Prompt)}: ", ct).ConfigureAwait(false);
            if (value.Length > 0)
                return new Secret(value);
            if (!item.Detail.Required)
                return null;
            ctx.Host.Warn($"{Sanitize.Apply(item.Name)} is required");
        }
    }

    private static async Task<PendingCredential?> ObtainAsync(Ctx ctx, Item item, CancellationToken ct)
    {
        if (item.Source is { } source)
        {
            Secret? value = null;
            try
            {
                value = await FetchForAsync(ctx, item, source, null, ct).ConfigureAwait(false);
            }
            catch (FetchFailure failure) when (ctx.Host.IsTerminal())
            {
                ctx.Host.Warn(failure.Message);
                if (!await Confirmations.QuestionAsync(ctx.Host.Prompter, $"Enter {Sanitize.Apply(item.Name)} by hand? [y/N]", ct).ConfigureAwait(false))
                    throw Fail("job setup: stopped; nothing was stored");
            }
            catch (FetchFailure failure)
            {
                throw Fail(failure.Message);
            }
            if (value is not null)
                return Pending(item, value, await AskMetaAsync(ctx, item, null, ct).ConfigureAwait(false), provider: SourceType);
        }
        var typed = await PromptValueAsync(ctx, item, ct).ConfigureAwait(false);
        return typed is null ? null : Pending(item, typed, await AskMetaAsync(ctx, item, null, ct).ConfigureAwait(false));
    }

    private static async Task<PendingCredential?> FromAnswerAsync(Ctx ctx, Item item, SetupAnswer answer, CancellationToken ct)
    {
        if (answer.Kind is "keep" or "skip")
            return null;
        var meta = await AskMetaAsync(ctx, item, answer.Meta ?? JsRecords.Object([]), ct).ConfigureAwait(false);
        if (answer.Kind == "value")
            return Pending(item, answer.Value!, meta, answer.ExpiresAt);
        var source = item.Source!;
        Secret value;
        try
        {
            value = await FetchForAsync(ctx, item, source, answer.Profile, ct).ConfigureAwait(false);
        }
        catch (FetchFailure failure)
        {
            throw Fail(failure.Message);
        }
        return Pending(item, value, meta, answer.ExpiresAt, SourceType);
    }

    private static bool WantsValue(Ctx ctx, Item item) => item.Detail.Required ? item.State != "stored" : item.State == "missing" && !ctx.Job.Done;

    private static async Task<List<PendingCredential>> CollectEnableAsync(Ctx ctx, IReadOnlyDictionary<string, SetupAnswer> answers, CancellationToken ct)
    {
        var blocked = ctx.Items.Where(item => !answers.ContainsKey(item.Name) && item.Detail.Required && item.State != "stored" && item.Source is null).ToArray();
        if (blocked.Length > 0 && !ctx.Host.IsTerminal())
            throw Fail(
                $"job enable: credentials missing or expired: {string.Join(", ", blocked.Select(item => Sanitize.Apply(item.Name)))} — run dg job setup {ctx.Job.Name} in a terminal, or give --setup"
            );
        var output = new List<PendingCredential>();
        foreach (var item in ctx.Items)
        {
            PendingCredential? found = null;
            if (answers.TryGetValue(item.Name, out var answer))
                found = await FromAnswerAsync(ctx, item, answer, ct).ConfigureAwait(false);
            else if (WantsValue(ctx, item) && (item.Source is not null || ctx.Host.IsTerminal()))
                found = await ObtainAsync(ctx, item, ct).ConfigureAwait(false);
            if (found is not null)
                output.Add(found);
        }
        return output;
    }

    private static async Task<List<PendingCredential>> CollectSetupAsync(Ctx ctx, CancellationToken ct)
    {
        var output = new List<PendingCredential>();
        foreach (var item in ctx.Items)
        {
            var name = Sanitize.Apply(item.Name);
            if (item.State == "missing")
                ctx.Host.Warn($"{name}: missing");
            else if (item.State == "expired")
                ctx.Host.Warn($"{name}: expired {Day(item.ExpiresAt) ?? ""}".TrimEnd());
            else
                ctx.Host.Warn($"{name}: stored, updated {Day(item.UpdatedAt) ?? "unknown"}");
            if (item.State != "missing" && !await Confirmations.QuestionAsync(ctx.Host.Prompter, $"Replace {name}? [y/N]", ct).ConfigureAwait(false))
                continue;
            if (await ObtainAsync(ctx, item, ct).ConfigureAwait(false) is { } found)
                output.Add(found);
        }
        return output;
    }

    private static string? Day(string? stamp) => stamp is null ? null : stamp[..Math.Min(10, stamp.Length)];

    private static async Task AcceptFirstStoreAsync(Ctx ctx, List<string> stored, CancellationToken ct)
    {
        if (stored.Count == 0 || ctx.Status.Credentials.Length > 0)
            return;
        await MarkAsync(ctx.Host, ctx.Job.Name, prefixAccepted: true, null, ct).ConfigureAwait(false);
    }

    private static async Task<List<string>> StoreAsync(Ctx ctx, List<PendingCredential> items, bool grant, CancellationToken ct)
    {
        var stored = new List<string>();
        async Task<Exception> StopAsync(string what, Exception error)
        {
            try
            {
                await AcceptFirstStoreAsync(ctx, stored, ct).ConfigureAwait(false);
            }
            catch (Exception markError) when (markError is not OutOfMemoryException)
            {
                ctx.Host.Warn($"warning: could not record the prefix: {ErrorText.Describe(markError)}");
            }
            if (stored.Count > 0)
                ctx.Host.Warn($"stored: {string.Join(", ", stored)}");
            return Fail($"job {ctx.Verb}: {what}: {ErrorText.Describe(error)}");
        }
        foreach (var item in items)
        {
            try
            {
                await ctx.Client.SetAsync(item.Full, item.Value, item.Meta, ct).ConfigureAwait(false);
            }
            catch (Exception error) when (error is not OutOfMemoryException and not OperationCanceledException)
            {
                throw await StopAsync($"could not store {Sanitize.Apply(item.Name)}", error).ConfigureAwait(false);
            }
            stored.Add(Sanitize.Apply(item.Name));
        }
        if (grant)
        {
            try
            {
                await ctx.Client.EnsureGrantAsync(ct).ConfigureAwait(false);
            }
            catch (Exception error) when (error is not OutOfMemoryException and not OperationCanceledException)
            {
                throw await StopAsync("could not make the token", error).ConfigureAwait(false);
            }
        }
        return stored;
    }

    private static async Task CommitAsync(Ctx ctx, List<string> stored, bool enable, CancellationToken ct)
    {
        var (host, verb, job, _, status, _) = ctx;
        await JobSupport
            .WithConfigLockAsync(
                host,
                () =>
                {
                    JobSupport.RequireMigrated(JobSupport.ReadTable(host));
                    var entry = ReadEntry(host, job.Name);
                    var parsed = entry is null ? null : JobConfig.ParseJobEntry(job.Name, entry, host.Now, host.Zone);
                    if (entry is null || parsed is not AParsedJob { Entry: var accepted } || !accepted.Credentials.SequenceEqual(job.Credentials))
                        throw Fail($"job {verb}: job \"{job.Name}\" changed while it was set up — run the command again");
                    UndoRecord[] restores = [RestoreFile.Snapshot(host.Paths.DaemonConfigPath), RestoreFile.Snapshot(host.Paths.JobSourcesPath)];
                    try
                    {
                        JobSupport.Guard(() =>
                        {
                            JobSources.UpdateMarks(JobSourceRecords.PathsOf(host), job.Name, stored.Count > 0 && status.Credentials.Length == 0, job.Name);
                            if (enable && !(entry.TryGetProperty("enabled", out var enabled) && enabled is { Kind: JsKind.Boolean } && enabled.AsBoolean()))
                                ConfigStore.WriteJobEntry(host.Paths.DaemonConfigPath, job.Name, SourceBuilds.With(entry, "enabled", JsValue.True));
                        });
                    }
                    catch (Exception failure) when (failure is not OutOfMemoryException)
                    {
                        SourceRollback.RollBack(failure, restores, host.Paths, job.RecordKey, "");
                    }
                    return ValueTask.FromResult(0);
                },
                ct
            )
            .ConfigureAwait(false);
    }

    private static async Task RefreshAsync(Ctx ctx, CancellationToken ct)
    {
        var fetched = ctx.Items.Where(item => item.Source is not null).ToArray();
        if (fetched.Length == 0)
            throw Fail($"job setup: no credential of job \"{ctx.Job.Name}\" has a source — run dg job setup {ctx.Job.Name} to enter a value");
        var items = new List<PendingCredential>();
        foreach (var item in fetched)
        {
            Secret value;
            try
            {
                value = await FetchForAsync(ctx, item, item.Source!, null, ct).ConfigureAwait(false);
            }
            catch (FetchFailure failure)
            {
                throw Fail(failure.Message);
            }
            var kept = JsRecords.Object(item.Meta.Properties.Where(pair => pair.Key != "expiresAt"));
            items.Add(Pending(item, value, kept, provider: SourceType));
        }
        var stored = await StoreAsync(ctx, items, grant: false, ct).ConfigureAwait(false);
        await AcceptFirstStoreAsync(ctx, stored, ct).ConfigureAwait(false);
        ctx.Host.Say($"refreshed {string.Join(", ", stored)}");
        await NextLinesAsync(ctx, ct).ConfigureAwait(false);
    }

    private static async Task NextLinesAsync(Ctx ctx, CancellationToken ct)
    {
        try
        {
            var config = JobSupport.ReadTable(ctx.Host);
            var sharing = new HashSet<string>(StringComparer.Ordinal);
            if (config.TryGetProperty(JobConfig.JobsConfigKey, out var table) && JsRecords.IsRecord(table))
            {
                foreach (var (name, entry) in table!.Properties)
                {
                    if (JsRecords.IsRecord(entry) && Text(entry, "grant") is { } grant && grant.ToLowerInvariant() == ctx.Job.Prefix.ToLowerInvariant())
                        sharing.Add(name);
                }
            }
            var body = await JobSupport.CallDaemonAsync(ctx.Host, JobSupport.JobsPath, "GET", ct).ConfigureAwait(false);
            var running = new List<string>();
            if (body.TryGetProperty("jobs", out var rows) && rows is { Kind: JsKind.Array })
            {
                foreach (var row in rows.Items)
                {
                    var label = JobSupport.Text(row, "label");
                    if (sharing.Contains(label) && JobSupport.IsActive(JobSupport.Text(row, "state")))
                        running.Add(label);
                }
            }
            running.Sort(StringComparer.Ordinal);
            foreach (var name in running)
                ctx.Host.Say($"next: dg job restart {name}");
        }
        catch (Exception failure) when (failure is not OutOfMemoryException and not OperationCanceledException)
        {
            ctx.Host.Warn($"warning: could not read the job states: {ErrorText.Describe(failure)}");
        }
    }
}
