using System.Collections.Immutable;
using System.Text;
using Dg.Core.Credentials;
using Dg.Core.Daemon;
using Dg.Core.Json;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Jobs;

public sealed record SetupAnswer(string Kind)
{
    public Secret? Value { get; init; }

    public string? Profile { get; init; }

    public JsValue? Meta { get; init; }

    public string? ExpiresAt { get; init; }
}

public sealed record AnswerContext(string Name, bool Required, bool HasSource, string State);

/// <summary>The --setup answer reader of jobs/setup-answers.ts; an error text never holds a value.</summary>
public static class SetupAnswers
{
    private static readonly string[] TopKeys = ["version", "credentials"];
    private static readonly string[] AnswerKeys = ["value", "source", "keep", "skip", "meta", "expiresAt"];
    private static readonly string[] Kinds = ["value", "source", "keep", "skip"];
    private static readonly string[] UnsafeNames = ["__proto__", "constructor", "prototype"];
    private const string KindList = "\"value\", \"source\", \"keep\" and \"skip\"";

    private sealed class Refusal(string message) : Exception(message);

    public static WireResult<IReadOnlyDictionary<string, SetupAnswer>> Parse(string text, string job, ImmutableArray<string> credentials)
    {
        ArgumentNullException.ThrowIfNull(text);
        ArgumentNullException.ThrowIfNull(job);
        try
        {
            return WireResult<IReadOnlyDictionary<string, SetupAnswer>>.Ok(Read(text, job, credentials));
        }
        catch (Refusal refusal)
        {
            return WireResult<IReadOnlyDictionary<string, SetupAnswer>>.Fail(refusal.Message);
        }
    }

    public static string? Check(IReadOnlyDictionary<string, SetupAnswer> answers, IReadOnlyList<AnswerContext> contexts)
    {
        ArgumentNullException.ThrowIfNull(answers);
        ArgumentNullException.ThrowIfNull(contexts);
        foreach (var (name, required, hasSource, state) in contexts)
        {
            if (!answers.TryGetValue(name, out var answer))
                continue;
            if (answer.Kind == "source" && !hasSource)
                return $"--setup: {Quote(name)} has no source";
            if (answer.Kind == "skip" && required && state == "missing")
                return $"--setup: {Quote(name)} is required and missing, so \"skip\" does not fit";
            if (answer.Kind == "keep" && state == "missing")
                return $"--setup: {Quote(name)} is missing, so \"keep\" does not fit";
        }
        return null;
    }

    private static Refusal Refuse(string message) => new($"--setup: {message}");

    private static string Quote(string text) => $"\"{Sanitize.Apply(text)}\"";

    private static OrderedDictionary<string, SetupAnswer> Read(string text, string job, ImmutableArray<string> credentials)
    {
        if (!JsJson.TryParse(Encoding.UTF8.GetBytes(text), out var parsed))
            throw new Refusal("--setup is not valid JSON");
        if (!JsRecords.IsRecord(parsed))
            throw new Refusal("--setup must be a JSON object");
        foreach (var (key, _) in parsed!.Properties)
        {
            if (Array.IndexOf(TopKeys, key) < 0)
                throw Refuse($"unknown key {Quote(key)}");
        }
        if (Property(parsed, "version") is not { Kind: JsKind.Number } version || version.AsNumber() != 1)
            throw Refuse("\"version\" must be 1");
        var raw = Property(parsed, "credentials") is { Kind: not JsKind.Null } given ? given : JsRecords.Object([]);
        if (!JsRecords.IsRecord(raw))
            throw Refuse("\"credentials\" must be an object");
        var answers = new OrderedDictionary<string, SetupAnswer>(StringComparer.Ordinal);
        foreach (var (name, value) in raw.Properties)
        {
            if (Array.IndexOf(UnsafeNames, name) >= 0)
                throw Refuse($"{Quote(name)} is not a valid credential name");
            if (!credentials.Contains(name))
                throw Refuse($"{Quote(name)} is not a credential of job {Quote(job)}");
            answers[name] = ReadAnswer(name, value);
        }
        return answers;
    }

    private static SetupAnswer ReadAnswer(string name, JsValue raw)
    {
        if (!JsRecords.IsRecord(raw))
            throw Refuse($"the answer for {Quote(name)} must be an object");
        foreach (var (key, _) in raw.Properties)
        {
            if (Array.IndexOf(AnswerKeys, key) < 0)
                throw Refuse($"unknown key {Quote(key)} in the answer for {Quote(name)}");
        }
        string? kind = null;
        var given = 0;
        foreach (var candidate in Kinds)
        {
            if (raw.TryGetProperty(candidate, out _))
            {
                given++;
                kind ??= candidate;
            }
        }
        if (given > 1)
            throw Refuse($"the answer for {Quote(name)} gives more than one of {KindList}");
        if (kind is null)
            throw Refuse($"the answer for {Quote(name)} gives none of {KindList}");
        var meta = Property(raw, "meta") is { } metaValue ? ReadMeta(name, metaValue) : null;
        string? expiresAt = null;
        if (Property(raw, "expiresAt") is { } expires)
        {
            if (expires.Kind != JsKind.String)
                throw Refuse($"\"expiresAt\" for {Quote(name)} must be text");
            expiresAt = expires.AsString();
        }
        if (kind is "keep" or "skip" && (meta is not null || expiresAt is not null))
            throw Refuse($"\"meta\" and \"expiresAt\" do not apply to the \"{kind}\" answer for {Quote(name)}");
        switch (kind)
        {
            case "value":
                if (Property(raw, "value") is not { Kind: JsKind.String } value || value.AsString().Length == 0)
                    throw Refuse($"\"value\" for {Quote(name)} must be a non-empty text");
                return new SetupAnswer(kind) { Value = new Secret(value.AsString()), Meta = meta, ExpiresAt = expiresAt };
            case "source":
                return new SetupAnswer(kind) { Profile = ReadProfile(name, Property(raw, "source")!), Meta = meta, ExpiresAt = expiresAt };
            default:
                if (Property(raw, kind) is not { Kind: JsKind.Boolean } flag || !flag.AsBoolean())
                    throw Refuse($"\"{kind}\" for {Quote(name)} must be true");
                return new SetupAnswer(kind);
        }
    }

    private static JsValue ReadMeta(string name, JsValue raw)
    {
        var problem = $"\"meta\" for {Quote(name)} must map keys to text";
        if (!JsRecords.IsRecord(raw))
            throw Refuse(problem);
        foreach (var (key, value) in raw.Properties)
        {
            if (Array.IndexOf(UnsafeNames, key) >= 0 || value.Kind != JsKind.String)
                throw Refuse(problem);
        }
        return raw;
    }

    private static string? ReadProfile(string name, JsValue raw)
    {
        if (raw is { Kind: JsKind.Boolean } && raw.AsBoolean())
            return null;
        if (!JsRecords.IsRecord(raw) || raw.Properties.Count == 0 || raw.Properties.Any(property => property.Key != "profile"))
            throw Refuse($"\"source\" for {Quote(name)} must be true or an object with \"profile\"");
        var profile = Property(raw, "profile");
        if (profile is not { Kind: JsKind.String } || profile.AsString().Length == 0 || profile.AsString().StartsWith('-'))
            throw Refuse($"the \"profile\" for {Quote(name)} is not valid");
        return profile.AsString();
    }

    private static JsValue? Property(JsValue value, string key) => value.TryGetProperty(key, out var found) ? found : null;
}
