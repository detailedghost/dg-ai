using System.Collections.Immutable;
using Dg.Core.Daemon;
using Dg.Core.Files;
using Dg.Core.Json;
using Dg.Daemon.Config;
using Dg.Daemon.Errors;

namespace Dg.Daemon.Jobs;

/// <summary>The sources.json registry of jobs/sources.ts.</summary>
public static class JobSources
{
    private static readonly string[] GitKeys =
        ["kind", "url", "ref", "sha", "jobs", "declarationHash", "credentials", "pin", "tree", "prefixAccepted", "setupDone"];

    private static readonly string[] PathKeys = ["kind", "path", "jobs", "declarationHash", "credentials", "pin", "prefixAccepted", "setupDone"];

    private static readonly string[] CommandKeys = ["kind", "prefixAccepted", "setupDone"];

    private sealed class Invalid(string why) : Exception(why);

    public static bool IsTreeId(string value) => value.Length is 40 or 64 && IsLowerHex(value);

    public static bool CheckPin(JsValue? pin) =>
        JsRecords.IsRecord(pin)
        && pin!.Properties.Count == 2
        && Property(pin, "kind") is { Kind: JsKind.String } kind
        && kind.AsString() is "sha256" or "commit"
        && Property(pin, "value") is { Kind: JsKind.String } value
        && value.AsString().Length > 0
        && IsLowerHex(value.AsString());

    public static IReadOnlyDictionary<string, SourceRecord> ReadSourceRecords(SourcePaths paths)
    {
        ArgumentNullException.ThrowIfNull(paths);
        var file = paths.SourcesPath;
        var registry = new OrderedDictionary<string, SourceRecord>(StringComparer.Ordinal);
        if (!File.Exists(file))
            return registry;
        if (!JsJson.TryParse(File.ReadAllBytes(file), out var parsed))
            throw new DaemonCliException($"{file} is not valid JSON: the text is not valid JSON");
        if (!JsRecords.IsRecord(parsed))
            throw new DaemonCliException($"{file} must be a JSON object keyed by source name");
        foreach (var (source, raw) in parsed!.Properties)
        {
            if (!JobNames.IsJobName(source))
                throw new DaemonCliException($"{file}: source \"{source}\" is not a valid source name");
            try
            {
                registry[source] = CheckRecord(raw);
            }
            catch (Invalid invalid)
            {
                throw new DaemonCliException($"the record of \"{source}\" in {file} is not valid: it {invalid.Message}");
            }
        }
        return registry;
    }

    public static IReadOnlyDictionary<string, SourceRecord> ReadNamedSources(SourcePaths paths)
    {
        var named = new OrderedDictionary<string, SourceRecord>(StringComparer.Ordinal);
        foreach (var (source, record) in ReadSourceRecords(paths))
        {
            if (record is not CommandSourceRecord)
                named[source] = record;
        }
        return named;
    }

    public static void WriteSource(SourcePaths paths, string source, SourceRecord? record)
    {
        ArgumentNullException.ThrowIfNull(paths);
        ArgumentNullException.ThrowIfNull(source);
        var next = new List<KeyValuePair<string, JsValue>>();
        foreach (var (name, kept) in ReadSourceRecords(paths))
        {
            if (name != source)
                next.Add(new(name, ToJson(kept)));
        }
        if (record is not null)
            next.Add(new(source, ToJson(record)));
        PrivateFile.EnsureDirectory(paths.JobsDir);
        PreservingFile.Write(paths.SourcesPath, [.. JsJson.Stringify(JsRecords.Object(next), 2), (byte)'\n']);
    }

    public static SourceMatch? FindRecordByJob(IReadOnlyDictionary<string, SourceRecord> registry, string job)
    {
        ArgumentNullException.ThrowIfNull(registry);
        foreach (var (source, record) in registry)
        {
            var jobs = record switch
            {
                GitSourceRecord git => git.Jobs,
                PathSourceRecord path => path.Jobs,
                _ => [],
            };
            if (jobs.Contains(job))
                return new SourceMatch(source, record);
        }
        return null;
    }

    public static SourceMatch? FindMarkRecord(IReadOnlyDictionary<string, SourceRecord> registry, string job)
    {
        if (FindRecordByJob(registry, job) is { } found)
            return found;
        return registry.TryGetValue(job, out var own) && own is CommandSourceRecord ? new SourceMatch(job, own) : null;
    }

    public static void UpdateMarks(SourcePaths paths, string job, bool prefixAccepted, string? setupDone)
    {
        var found = FindMarkRecord(ReadSourceRecords(paths), job);
        var record = found?.Record ?? new CommandSourceRecord(SourceMarks.None);
        var done = record.Marks.SetupDone ?? [];
        var accept = prefixAccepted && record.Marks.PrefixAccepted != true;
        var finish = setupDone is not null && !done.Contains(setupDone);
        if (found is not null && !accept && !finish)
            return;
        var marks = record.Marks with
        {
            PrefixAccepted = accept ? true : record.Marks.PrefixAccepted,
            SetupDone = finish ? done.Add(setupDone!) : record.Marks.SetupDone,
        };
        WriteSource(paths, found?.Source ?? job, record with { Marks = marks });
    }

    public static JsValue ToJson(SourceRecord record)
    {
        ArgumentNullException.ThrowIfNull(record);
        var values = new Dictionary<string, JsValue>(StringComparer.Ordinal);
        string[] canonical;
        switch (record)
        {
            case GitSourceRecord git:
                canonical = GitKeys;
                values["kind"] = JsRecords.String("git");
                values["url"] = JsRecords.String(git.Url);
                values["ref"] = git.Ref is null ? JsValue.Null : JsRecords.String(git.Ref);
                values["sha"] = JsRecords.String(git.Sha);
                values["jobs"] = JsRecords.Strings(git.Jobs);
                values["declarationHash"] = JsRecords.String(git.DeclarationHash);
                values["credentials"] = git.Credentials;
                AddPin(values, git.Pin);
                if (git.Tree is not null)
                    values["tree"] = JsRecords.String(git.Tree);
                break;
            case PathSourceRecord path:
                canonical = PathKeys;
                values["kind"] = JsRecords.String("path");
                values["path"] = JsRecords.String(path.Path);
                values["jobs"] = JsRecords.Strings(path.Jobs);
                if (path.DeclarationHash is not null)
                    values["declarationHash"] = JsRecords.String(path.DeclarationHash);
                values["credentials"] = path.Credentials;
                AddPin(values, path.Pin);
                break;
            default:
                canonical = CommandKeys;
                values["kind"] = JsRecords.String("command");
                break;
        }
        if (record.Marks.PrefixAccepted is { } accepted)
            values["prefixAccepted"] = JsRecords.Bool(accepted);
        if (record.Marks.SetupDone is { } setup)
            values["setupDone"] = JsRecords.Strings(setup);
        var ordered = new List<KeyValuePair<string, JsValue>>(values.Count);
        foreach (var key in record.KeyOrder)
        {
            if (values.Remove(key, out var value))
                ordered.Add(new(key, value));
        }
        foreach (var key in canonical)
        {
            if (values.Remove(key, out var value))
                ordered.Add(new(key, value));
        }
        return JsRecords.Object(ordered);
    }

    private static void AddPin(Dictionary<string, JsValue> values, SourcePin? pin)
    {
        if (pin is null)
            return;
        KeyValuePair<string, JsValue> kind = new("kind", JsRecords.String(pin.Kind));
        KeyValuePair<string, JsValue> value = new("value", JsRecords.String(pin.Value));
        values["pin"] = JsRecords.Object(pin.ValueFirst ? [value, kind] : [kind, value]);
    }

    private static SourceRecord CheckRecord(JsValue raw)
    {
        if (!JsRecords.IsRecord(raw))
            throw new Invalid("is not an object");
        var kind = Property(raw, "kind") is { Kind: JsKind.String } kindValue ? kindValue.AsString() : null;
        var allowed = kind switch
        {
            "git" => GitKeys,
            "path" => PathKeys,
            "command" => CommandKeys,
            _ => throw new Invalid("has a \"kind\" that is not \"git\", \"path\" or \"command\""),
        };
        foreach (var (key, _) in raw.Properties)
        {
            if (Array.IndexOf(allowed, key) < 0)
                throw new Invalid($"has the unknown key {JsRecords.Quote(key)}");
        }
        var prefixAccepted = Property(raw, "prefixAccepted");
        if (prefixAccepted is not null && prefixAccepted.Kind != JsKind.Boolean)
            throw new Invalid("has a \"prefixAccepted\" that is not a boolean");
        var setupDone = Property(raw, "setupDone");
        if (setupDone is not null && !TryJobNames(setupDone, out _))
            throw new Invalid("has a \"setupDone\" that is not an array of job names");
        var marks = new SourceMarks(prefixAccepted?.AsBoolean(), setupDone is null ? null : Names(setupDone));
        var order = KeysOf(raw);
        return kind switch
        {
            "command" => new CommandSourceRecord(marks) { KeyOrder = order },
            "path" => CheckPathRecord(raw, marks) with { KeyOrder = order },
            _ => CheckGitRecord(raw, marks) with { KeyOrder = order },
        };
    }

    private static PathSourceRecord CheckPathRecord(JsValue raw, SourceMarks marks)
    {
        if (Property(raw, "path") is not { Kind: JsKind.String } path || !JobPaths.IsAbsolute(path.AsString()))
            throw new Invalid("has a \"path\" that is not an absolute path");
        if (!TryJobNames(Property(raw, "jobs"), out var jobs))
            throw new Invalid("has \"jobs\" that is not an array of job names");
        var hash = Property(raw, "declarationHash");
        if (hash is not null && !(hash.Kind == JsKind.String && hash.AsString().Length == 64 && IsLowerHex(hash.AsString())))
            throw new Invalid("has a \"declarationHash\" that is not 64 hexadecimal characters");
        if (Property(raw, "credentials") is not { Kind: JsKind.Object } credentials)
            throw new Invalid("has \"credentials\" that is not an object");
        return new PathSourceRecord(path.AsString(), jobs, hash?.AsString(), credentials, PinOf(raw), marks);
    }

    private static GitSourceRecord CheckGitRecord(JsValue raw, SourceMarks marks)
    {
        if (Property(raw, "url") is not { Kind: JsKind.String } url || url.AsString().StartsWith('-'))
            throw new Invalid("has a \"url\" that is not a string or starts with \"-\"");
        var reference = Property(raw, "ref");
        if (reference is not { Kind: JsKind.Null or JsKind.String })
            throw new Invalid("has a \"ref\" that is not a string or null");
        if (reference.Kind == JsKind.String && reference.AsString().StartsWith('-'))
            throw new Invalid("has a \"ref\" that starts with \"-\"");
        if (Property(raw, "sha") is not { Kind: JsKind.String } sha || sha.AsString().Length != 40 || !IsLowerHex(sha.AsString()))
            throw new Invalid("has a \"sha\" that is not 40 hexadecimal characters");
        if (!TryJobNames(Property(raw, "jobs"), out var jobs))
            throw new Invalid("has \"jobs\" that is not an array of job names");
        if (Property(raw, "declarationHash") is not { Kind: JsKind.String } hash)
            throw new Invalid("has a \"declarationHash\" that is not a string");
        if (Property(raw, "credentials") is not { Kind: JsKind.Object } credentials)
            throw new Invalid("has \"credentials\" that is not an object");
        var pin = PinOf(raw);
        var tree = Property(raw, "tree");
        if (tree is not null && !(tree.Kind == JsKind.String && IsTreeId(tree.AsString())))
            throw new Invalid("has a \"tree\" that is not a git tree id");
        return new GitSourceRecord(
            url.AsString(),
            reference.Kind == JsKind.String ? reference.AsString() : null,
            sha.AsString(),
            jobs,
            hash.AsString(),
            credentials,
            pin,
            tree?.AsString(),
            marks
        );
    }

    private static SourcePin? PinOf(JsValue raw)
    {
        if (!raw.TryGetProperty("pin", out var pin))
            return null;
        if (!CheckPin(pin))
            throw new Invalid("has a \"pin\" that is not a sha256 or commit pin");
        return new SourcePin(Property(pin, "kind")!.AsString(), Property(pin, "value")!.AsString())
        {
            ValueFirst = pin!.Properties[0].Key == "value",
        };
    }

    private static bool TryJobNames(JsValue? value, out ImmutableArray<string> names)
    {
        names = [];
        if (value is not { Kind: JsKind.Array })
            return false;
        foreach (var item in value.Items)
        {
            if (item.Kind != JsKind.String || !JobNames.IsJobName(item.AsString()))
                return false;
        }
        names = Names(value);
        return true;
    }

    private static ImmutableArray<string> Names(JsValue value)
    {
        var names = ImmutableArray.CreateBuilder<string>(value.Items.Count);
        foreach (var item in value.Items)
            names.Add(item.AsString());
        return names.MoveToImmutable();
    }

    private static ImmutableArray<string> KeysOf(JsValue raw)
    {
        var keys = ImmutableArray.CreateBuilder<string>(raw.Properties.Count);
        foreach (var (key, _) in raw.Properties)
            keys.Add(key);
        return keys.MoveToImmutable();
    }

    private static bool IsLowerHex(string text)
    {
        foreach (var c in text)
        {
            if (c is not ((>= '0' and <= '9') or (>= 'a' and <= 'f')))
                return false;
        }
        return true;
    }

    private static JsValue? Property(JsValue? value, string key) =>
        value is not null && value.TryGetProperty(key, out var found) ? found : null;
}
