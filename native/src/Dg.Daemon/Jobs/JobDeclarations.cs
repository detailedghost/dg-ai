using System.Collections.Immutable;
using System.Security.Cryptography;
using System.Text;
using Dg.Core.Daemon;
using Dg.Core.Json;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Jobs;

public sealed record DeclarationContext(string Source, string SourceDir, string StateRoot);

public sealed record DeclaredJob(string Name, JsValue Entry);

public sealed record Declaration(ImmutableArray<DeclaredJob> Jobs, JsValue Credentials, ImmutableArray<string> Requires, ImmutableArray<string>? Build);

public sealed record DeclaredCredential(
    string Name,
    bool Required,
    string Prompt,
    string? Env,
    JsValue? Source,
    JsValue Meta,
    ImmutableArray<string> Jobs
);

/// <summary>The package.json "dg" block checks of jobs/declaration.ts.</summary>
public static class JobDeclarations
{
    private const string SourceType = "aws-secretsmanager";
    private const int MaxJobs = 16;
    private const int MaxArgv = 64;
    private const int MaxString = 1024;
    private const int MaxPrompt = 200;
    private const int MaxCredentials = 16;
    private const string BuildRule = "\"build\" must be a non-empty array of non-empty strings";

    private static readonly string[] DgKeys = ["jobs", "credentials", "requires", "build"];
    private static readonly string[] ForbiddenJobKeys = ["grant", "cwd", "enabled", "passEnv", "credentialEnv"];
    private static readonly string[] DetailKeys = ["prompt", "required", "meta", "source", "env"];
    private static readonly string[] SourceKeys = ["type", "secretId", "region", "key", "profile"];
    private static readonly string[] SecretLikeWords = ["value", "secret", "token", "password"];
    private static readonly string[] StoreOwnedMeta = ["provider", "createdBy"];
    private static readonly string[] StructuredMeta = ["scopes", "expiresAt"];
    private static readonly string[] MetaDetailKeys = ["prompt", "default"];

    private sealed class Refusal(string message) : Exception(message);

    public static WireResult<Declaration> ParseJobDeclaration(JsValue? packageJson, DeclarationContext context, DateTimeOffset now, TimeZoneInfo zone)
    {
        ArgumentNullException.ThrowIfNull(context);
        ArgumentNullException.ThrowIfNull(zone);
        try
        {
            return Read(packageJson, context, now, zone);
        }
        catch (Refusal refusal)
        {
            return WireResult<Declaration>.Fail(refusal.Message);
        }
    }

    public static string DeclarationHash(JsValue dg)
    {
        ArgumentNullException.ThrowIfNull(dg);
        return Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(Canonical(dg))));
    }

    public static ImmutableArray<DeclaredCredential> DescribeCredentials(ImmutableArray<DeclaredJob> jobs, JsValue details)
    {
        ArgumentNullException.ThrowIfNull(details);
        var byName = new Dictionary<string, JsValue>(StringComparer.Ordinal);
        foreach (var (name, value) in details.Properties)
            byName[CredentialsFormat.JsLowerCase(name)] = value;
        var listing = new List<(string Name, List<string> Jobs)>();
        foreach (var job in jobs)
        {
            foreach (var name in Strings(Property(job.Entry, "credentials")))
            {
                var at = listing.FindIndex(item => item.Name == name);
                if (at < 0)
                    listing.Add((name, [job.Name]));
                else
                    listing[at].Jobs.Add(job.Name);
            }
        }
        var described = ImmutableArray.CreateBuilder<DeclaredCredential>(listing.Count);
        foreach (var (name, owners) in listing)
        {
            var detail = byName.GetValueOrDefault(name);
            var prompt = Property(detail, "prompt");
            var env = Property(detail, "env");
            described.Add(
                new DeclaredCredential(
                    name,
                    Property(detail, "required") is not { Kind: JsKind.Boolean } required || required.AsBoolean(),
                    prompt is { Kind: JsKind.String } ? prompt.AsString() : name,
                    env is { Kind: JsKind.String } ? env.AsString() : null,
                    Property(detail, "source"),
                    Property(detail, "meta") is { Kind: not JsKind.Null } meta ? meta : JsRecords.Object([]),
                    [.. owners]
                )
            );
        }
        return described.MoveToImmutable();
    }

    private static WireResult<Declaration> Read(JsValue? packageJson, DeclarationContext context, DateTimeOffset now, TimeZoneInfo zone)
    {
        if (!JsRecords.IsRecord(packageJson) || !packageJson!.TryGetProperty("dg", out var dg))
            return WireResult<Declaration>.Fail("no \"dg\" key in package.json");
        if (!JsRecords.IsRecord(dg))
            return WireResult<Declaration>.Fail("\"dg\" must be an object");
        var stray = UnknownKeys(dg!, DgKeys);
        if (stray.Count > 0)
            return WireResult<Declaration>.Fail($"unknown key(s): {string.Join(", ", stray)}");
        CheckStrings(dg!);
        var rawJobs = Property(dg, "jobs");
        if (rawJobs is not null && !JsRecords.IsRecord(rawJobs))
            throw new Refusal("\"jobs\" must be an object keyed by job name");
        var entries = rawJobs?.Properties ?? [];
        if (entries.Count > MaxJobs)
            throw new Refusal($"a \"dg\" block can declare {MaxJobs} jobs at most");
        var drafts = new List<(string Name, JsDraft Entry)>(entries.Count);
        foreach (var (name, raw) in entries)
            drafts.Add((name, DeclaredJobDraft(name, raw, context, now, zone)));
        var credentials = CheckCredentials(drafts, Property(dg, "credentials"));
        BindEnv(drafts, credentials, now, zone);
        var requiresValue = Property(dg, "requires");
        ImmutableArray<string> requires = requiresValue is null ? [] : StringList(requiresValue, "\"requires\" must be an array of executable names", bare: true);
        var buildValue = Property(dg, "build");
        ImmutableArray<string>? build = buildValue is null ? null : StringList(buildValue, BuildRule, bare: false);
        if (build is { Length: 0 })
            throw new Refusal(BuildRule);
        var jobs = ImmutableArray.CreateBuilder<DeclaredJob>(drafts.Count);
        foreach (var (name, entry) in drafts)
            jobs.Add(new DeclaredJob(name, entry.ToJs()));
        return WireResult<Declaration>.Ok(new Declaration(jobs.MoveToImmutable(), credentials, requires, build));
    }

    private static JsDraft DeclaredJobDraft(string name, JsValue raw, DeclarationContext context, DateTimeOffset now, TimeZoneInfo zone)
    {
        Refusal Fail(string message) => new($"job \"{name}\": {message}");
        if (!JobNames.IsJobName(name))
            throw Fail($"name {JobConfig.JobNameRule}");
        if (!JsRecords.IsRecord(raw))
            throw Fail("must be an object");
        foreach (var key in ForbiddenJobKeys)
        {
            if (raw.TryGetProperty(key, out _))
                throw Fail($"the key \"{key}\" is set by dg");
        }
        var argv = Property(raw, "argv");
        if (argv is { Kind: JsKind.Array } && argv.Items.Count > MaxArgv)
            throw Fail($"\"argv\" can hold {MaxArgv} items at most");
        var credentialList = Property(raw, "credentials");
        if (credentialList is not null && credentialList.Kind != JsKind.Array)
            throw Fail("\"credentials\" must be an array of credential names");
        var entry = JsDraft.From(raw);
        entry.Set("cwd", JsRecords.String(context.SourceDir));
        if (Property(raw, "envFile") is { } envFile)
        {
            var stateDir = JobNames.JobStateDir(context.StateRoot, name);
            var file = envFile.Kind == JsKind.String && IsRelativeSafe(envFile.AsString()) ? JobPaths.Resolve(stateDir, envFile.AsString()) : null;
            if (file is null || !JobPaths.InsideRoot(stateDir, file))
                throw Fail("\"envFile\" must be a relative path inside the state folder of the job");
            entry.Set("envFile", JsRecords.String(file));
        }
        if (argv is { Kind: JsKind.Array, Items: [{ Kind: JsKind.String } first, ..] } && first.AsString().Contains('/', StringComparison.Ordinal))
        {
            if (!JobPaths.InsideRoot(context.SourceDir, JobPaths.Resolve(context.SourceDir, first.AsString())))
                throw Fail("\"argv\" must stay inside the repository");
        }
        var declared = credentialList is { Kind: JsKind.Array } ? credentialList.Items.Count : 0;
        if (declared == 0)
            entry.Remove("credentials");
        else
            entry.Set("grant", JsRecords.String(context.Source));
        var parsed = JobConfig.ParseJobEntry(name, entry.ToJs(), now, zone);
        if (parsed is RejectedJob rejected)
            throw Fail(rejected.Error);
        if (declared > 0)
            entry.Set("credentials", JsRecords.Strings(((AParsedJob)parsed).Entry.Credentials));
        return entry;
    }

    private static bool IsRelativeSafe(string path) =>
        path.Length > 0 && !JobPaths.IsAbsolute(path) && !JobPaths.IsAbsolute(path, Dg.Core.Paths.DgPlatform.Windows);

    private static JsValue CheckCredentials(List<(string Name, JsDraft Entry)> jobs, JsValue? details)
    {
        if (details is not null && !JsRecords.IsRecord(details))
            throw new Refusal("\"credentials\" must be an object");
        var listed = new HashSet<string>(StringComparer.Ordinal);
        foreach (var (_, entry) in jobs)
        {
            foreach (var name in Strings(entry["credentials"]))
                listed.Add(name);
        }
        if (listed.Count > MaxCredentials)
            throw new Refusal($"a \"dg\" block can declare {MaxCredentials} credentials at most");
        var given = details ?? JsRecords.Object([]);
        var seen = new HashSet<string>(StringComparer.Ordinal);
        foreach (var (name, value) in given.Properties)
        {
            var folded = CredentialsFormat.JsLowerCase(name);
            if (!seen.Add(folded))
                throw new Refusal($"credential \"{folded}\" is declared two times in \"credentials\" (names ignore letter case)");
            if (!listed.Contains(folded))
                throw new Refusal($"credential \"{name}\" is not in the \"credentials\" list of a job");
            CheckDetails(name, value);
        }
        return given;
    }

    private static void CheckDetails(string name, JsValue details)
    {
        Refusal Fail(string message) => new($"credential \"{name}\": {message}");
        if (!JsRecords.IsRecord(details))
            throw Fail("must be an object");
        var stray = UnknownKeys(details, DetailKeys);
        if (stray.Count > 0)
            throw Fail($"unknown key(s): {string.Join(", ", stray)}");
        var prompt = Property(details, "prompt");
        if (prompt is not null && (prompt.Kind != JsKind.String || prompt.AsString().Length > MaxPrompt))
            throw Fail($"\"prompt\" must be a string of {MaxPrompt} characters at most");
        var required = Property(details, "required");
        if (required is not null && required.Kind != JsKind.Boolean)
            throw Fail("\"required\" must be a boolean");
        if (Property(details, "env") is { } env)
        {
            if (env.Kind != JsKind.String)
                throw Fail("\"env\" must be a variable name");
            if (JobConfig.EnvNameProblem(env.AsString()) is { } problem)
                throw Fail($"\"env\": {problem}");
            if (required is { Kind: JsKind.Boolean } && !required.AsBoolean())
                throw Fail("\"env\" needs a required credential — a bound credential is required at launch");
        }
        if (Property(details, "meta") is { } meta)
            CheckMeta(name, meta);
        if (Property(details, "source") is { } source)
            CheckSource(name, source);
    }

    private static void CheckMeta(string name, JsValue meta)
    {
        Refusal Fail(string message) => new($"credential \"{name}\": {message}");
        if (!JsRecords.IsRecord(meta))
            throw Fail("\"meta\" must be an object");
        foreach (var (key, value) in meta.Properties)
        {
            if (IsSecretLike(key))
                throw Fail($"the meta key \"{key}\" looks like a secret");
            if (Array.IndexOf(StoreOwnedMeta, key) >= 0)
                throw Fail($"the meta key \"{key}\" is set by dg");
            if (Array.IndexOf(StructuredMeta, key) >= 0)
                throw Fail($"the meta key \"{key}\" cannot be given as text");
            if (!JsRecords.IsRecord(value) || UnknownKeys(value, MetaDetailKeys).Count > 0)
                throw Fail($"the meta key \"{key}\" must be an object with \"prompt\" and \"default\"");
            var prompt = Property(value, "prompt");
            if (prompt is not { Kind: JsKind.String } || prompt.AsString().Length > MaxPrompt)
                throw Fail($"the meta key \"{key}\" needs a \"prompt\" of {MaxPrompt} characters at most");
            var fallback = Property(value, "default");
            if (fallback is not null && (fallback.Kind != JsKind.String || fallback.AsString().Length > MaxPrompt))
                throw Fail($"the meta key \"{key}\" needs a \"default\" of {MaxPrompt} characters at most");
        }
    }

    private static void CheckSource(string name, JsValue source)
    {
        Refusal Fail(string message) => new($"credential \"{name}\": {message}");
        if (!JsRecords.IsRecord(source))
            throw Fail("\"source\" must be an object");
        var type = Property(source, "type");
        if (type is not { Kind: JsKind.String } || type.AsString() != SourceType)
            throw Fail($"unknown source type {(type is { Kind: JsKind.String } ? $"\"{type.AsString()}\"" : "(missing)")}");
        var stray = UnknownKeys(source, SourceKeys);
        if (stray.Count > 0)
            throw Fail($"unknown key \"{stray[0]}\" in \"source\"");
        foreach (var key in (string[])["secretId", "region"])
        {
            if (!IsValidSourceText(Property(source, key)))
                throw Fail($"\"{key}\" is not valid");
        }
        if (!IsRegion(Property(source, "region")!.AsString()))
            throw Fail("\"region\" is not valid");
        foreach (var key in (string[])["key", "profile"])
        {
            var value = Property(source, key);
            if (value is not null && !IsValidSourceText(value))
                throw Fail($"\"{key}\" is not valid");
        }
    }

    private static bool IsValidSourceText(JsValue? value) =>
        value is { Kind: JsKind.String } && value.AsString().Length > 0 && !value.AsString().StartsWith('-');

    private static bool IsRegion(string text)
    {
        if (text.Length == 0)
            return false;
        foreach (var c in text)
        {
            if (c is not ((>= 'a' and <= 'z') or (>= '0' and <= '9') or '-'))
                return false;
        }
        return true;
    }

    private static bool IsSecretLike(string key)
    {
        foreach (var word in SecretLikeWords)
        {
            for (var at = 0; at + word.Length <= key.Length; at++)
            {
                var match = true;
                for (var i = 0; i < word.Length && match; i++)
                {
                    var c = key[at + i];
                    match = (c is >= 'A' and <= 'Z' ? (char)(c + 32) : c) == word[i];
                }
                if (match)
                    return true;
            }
        }
        return false;
    }

    private static void BindEnv(List<(string Name, JsDraft Entry)> jobs, JsValue details, DateTimeOffset now, TimeZoneInfo zone)
    {
        var variables = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var (name, value) in details.Properties)
        {
            if (Property(value, "env") is { Kind: JsKind.String } env)
                variables[CredentialsFormat.JsLowerCase(name)] = env.AsString();
        }
        if (variables.Count == 0)
            return;
        foreach (var (name, entry) in jobs)
        {
            var bound = new List<KeyValuePair<string, JsValue>>();
            foreach (var credential in Strings(entry["credentials"]))
            {
                if (!variables.TryGetValue(credential, out var variable))
                    continue;
                if (bound.Exists(pair => pair.Key == variable))
                    throw new Refusal($"job \"{name}\": environment variable {JsRecords.Quote(variable)} is bound to two credentials");
                bound.Add(new(variable, JsRecords.String(credential)));
            }
            if (bound.Count == 0)
                continue;
            entry.Set("credentialEnv", JsRecords.Object(bound));
            if (JobConfig.ParseJobEntry(name, entry.ToJs(), now, zone) is RejectedJob rejected)
                throw new Refusal($"job \"{name}\": {rejected.Error}");
        }
    }

    private static ImmutableArray<string> StringList(JsValue value, string message, bool bare)
    {
        if (value.Kind != JsKind.Array)
            throw new Refusal(message);
        var items = ImmutableArray.CreateBuilder<string>(value.Items.Count);
        foreach (var item in value.Items)
        {
            if (item.Kind != JsKind.String || item.AsString().Length == 0)
                throw new Refusal(message);
            var text = item.AsString();
            if (bare && (text.Contains('/', StringComparison.Ordinal) || text.Contains('\\', StringComparison.Ordinal)))
                throw new Refusal(message);
            items.Add(text);
        }
        return items.MoveToImmutable();
    }

    private static void CheckStrings(JsValue root)
    {
        var pending = new Stack<JsValue>();
        pending.Push(root);
        while (pending.Count > 0)
        {
            var value = pending.Pop();
            switch (value.Kind)
            {
                case JsKind.String when value.AsString().Length > MaxString:
                    throw new Refusal($"a string in the \"dg\" block is longer than {MaxString} characters");
                case JsKind.Array:
                    foreach (var item in value.Items)
                        pending.Push(item);
                    break;
                case JsKind.Object:
                    foreach (var (_, item) in value.Properties)
                        pending.Push(item);
                    break;
            }
        }
    }

    private static List<string> UnknownKeys(JsValue value, string[] allowed)
    {
        List<string> stray = [];
        foreach (var (key, _) in value.Properties)
        {
            if (Array.IndexOf(allowed, key) < 0)
                stray.Add(key);
        }
        return stray;
    }

    private static JsValue? Property(JsValue? value, string key) =>
        value is not null && value.TryGetProperty(key, out var found) ? found : null;

    private static IEnumerable<string> Strings(JsValue? value)
    {
        if (value is not { Kind: JsKind.Array })
            yield break;
        foreach (var item in value.Items)
        {
            if (item.Kind == JsKind.String)
                yield return item.AsString();
        }
    }

    private static string Canonical(JsValue root)
    {
        var builder = new StringBuilder();
        var pending = new Stack<object>();
        pending.Push(root);
        while (pending.Count > 0)
        {
            switch (pending.Pop())
            {
                case string text:
                    builder.Append(text);
                    break;
                case JsValue { Kind: JsKind.Array } array:
                    pending.Push("]");
                    for (var i = array.Items.Count - 1; i >= 0; i--)
                    {
                        pending.Push(array.Items[i]);
                        if (i > 0)
                            pending.Push(",");
                    }
                    pending.Push("[");
                    break;
                case JsValue { Kind: JsKind.Object } record:
                    var keys = new List<KeyValuePair<string, JsValue>>(record.Properties);
                    keys.Sort(static (a, b) => string.CompareOrdinal(a.Key, b.Key));
                    pending.Push("}");
                    for (var i = keys.Count - 1; i >= 0; i--)
                    {
                        pending.Push(keys[i].Value);
                        pending.Push(JsRecords.Quote(keys[i].Key) + ":");
                        if (i > 0)
                            pending.Push(",");
                    }
                    pending.Push("{");
                    break;
                case JsValue leaf:
                    builder.Append(Encoding.UTF8.GetString(JsJson.Stringify(leaf)));
                    break;
            }
        }
        return builder.ToString();
    }
}
