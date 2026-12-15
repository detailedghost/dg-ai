using System.Collections.Immutable;
using System.Text;
using Dg.Core.Json;
using Dg.Daemon.Commands;

namespace Dg.Daemon.Jobs;

/// <summary>The approval text input of formatRequest; ToString prints the URL with no user part.</summary>
public sealed record RequestInput(string Source, ImmutableArray<DeclaredJob> Jobs, JsValue Credentials, ImmutableArray<string> Requires)
{
    public string? Url { get; init; }

    public string? Ref { get; init; }

    public string? Sha { get; init; }

    public string? Path { get; init; }

    public IReadOnlyList<string>? Build { get; init; }

    public IReadOnlyDictionary<string, string>? ExistingState { get; init; }

    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("Source = ").Append(Source).Append(", Url = ").Append(Url is null ? null : SourceUrls.DisplayUrl(Url));
        builder.Append(", Ref = ").Append(Ref).Append(", Sha = ").Append(Sha).Append(", Path = ").Append(Path);
        return true;
    }
}

/// <summary>formatRequest, quote, show and credentialLines of job-source.ts.</summary>
public static class SourceRequest
{
    public static readonly string[] ModeKeys = ["continuous", "schedule", "every"];

    private static readonly string[] ShownKeys = ["feed", "notify", "timeoutMs", "envFile", "stopTimeoutMs"];
    private static readonly string[] SourceFields = ["secretId", "region", "key", "profile"];

    public static string QuoteValue(string value)
    {
        ArgumentNullException.ThrowIfNull(value);
        return $"\"{Sanitize.Apply(value.Replace("\\", "\\\\", StringComparison.Ordinal).Replace("\"", "\\\"", StringComparison.Ordinal))}\"";
    }

    public static string Quote(string part)
    {
        ArgumentNullException.ThrowIfNull(part);
        var text = Sanitize.Apply(part);
        return text.Length == 0 || NeedsQuotes(text) ? QuoteValue(part) : text;
    }

    public static string Show(JsValue? value) => value is { Kind: JsKind.String } ? QuoteValue(value.AsString()) : JobSupport.JsText(value);

    public static ImmutableArray<string> CredentialLines(DeclaredCredential credential)
    {
        ArgumentNullException.ThrowIfNull(credential);
        var source = "none";
        if (credential.Source is { } raw && JobSupport.Truthy(raw))
        {
            var parts = new List<string>();
            foreach (var key in SourceFields)
            {
                if (raw.TryGetProperty(key, out var field) && field is not null)
                    parts.Add($"{key}={QuoteValue(JobSupport.JsText(field))}");
            }
            raw.TryGetProperty("type", out var type);
            source = $"{JobSupport.JsText(type)} {string.Join(' ', parts)}";
        }
        var jobs = string.Join(", ", credential.Jobs.Select(Sanitize.Apply));
        var env = credential.Env is null ? "" : $", → env {Sanitize.Apply(credential.Env)} (required at launch)";
        var lines = ImmutableArray.CreateBuilder<string>();
        lines.Add(
            $"credential {Sanitize.Apply(credential.Name)}: {(credential.Required ? "required" : "optional")}, prompt {QuoteValue(credential.Prompt)}, source {source}, used by {jobs}{env}"
        );
        foreach (var (key, meta) in credential.Meta.Properties)
        {
            meta.TryGetProperty("prompt", out var prompt);
            var fallback = meta.TryGetProperty("default", out var given) && given is not null ? $", default {QuoteValue(JobSupport.JsText(given))}" : "";
            lines.Add($"  meta {QuoteValue(key)}: prompt {QuoteValue(JobSupport.JsText(prompt))}{fallback}");
        }
        return lines.ToImmutable();
    }

    public static string ModeOf(JsValue entry)
    {
        ArgumentNullException.ThrowIfNull(entry);
        foreach (var key in ModeKeys)
        {
            if (entry.TryGetProperty(key, out _))
                return key;
        }
        return "continuous";
    }

    public static string Format(RequestInput input)
    {
        ArgumentNullException.ThrowIfNull(input);
        var lines = new List<string> { $"source: {Sanitize.Apply(input.Source)}" };
        if (input.Path is null)
        {
            lines.Add($"url: {Sanitize.Apply(SourceUrls.DisplayUrl(input.Url ?? ""))}");
            lines.Add($"ref: {(input.Ref is null ? "(default branch)" : Sanitize.Apply(input.Ref))}");
            lines.Add($"sha: {input.Sha}");
        }
        else
        {
            lines.Add($"path: {Sanitize.Apply(input.Path)}");
        }
        foreach (var (name, entry) in input.Jobs)
        {
            var mode = ModeOf(entry);
            entry.TryGetProperty(mode, out var modeValue);
            lines.Add($"job {Sanitize.Apply(name)}");
            lines.Add($"  argv: {string.Join(' ', Strings(entry, "argv").Select(Quote))}");
            lines.Add($"  {mode}: {Show(modeValue)}");
            foreach (var key in ShownKeys)
            {
                if (entry.TryGetProperty(key, out var value) && value is not null)
                    lines.Add($"  {key}: {Show(value)}");
            }
            if (input.ExistingState is not null && input.ExistingState.TryGetValue(name, out var kept))
                lines.Add($"  {Sanitize.Apply($"state folder exists: {kept} (kept from an earlier job)")}");
        }
        lines.Add($"credential prefix: {Sanitize.Apply(input.Source)}/");
        foreach (var credential in JobDeclarations.DescribeCredentials(input.Jobs, input.Credentials))
            lines.AddRange(CredentialLines(credential));
        if (input.Requires.Length > 0)
            lines.Add($"requires: {string.Join(", ", input.Requires.Select(Quote))}");
        if (input.Build is not null)
            lines.Add($"build: {string.Join(' ', input.Build.Select(Quote))}");
        return string.Join('\n', lines);
    }

    public static IEnumerable<string> Strings(JsValue entry, string key)
    {
        ArgumentNullException.ThrowIfNull(entry);
        if (!entry.TryGetProperty(key, out var list) || list is not { Kind: JsKind.Array })
            yield break;
        foreach (var item in list.Items)
            yield return JobSupport.JsText(item);
    }

    private static bool NeedsQuotes(string text)
    {
        foreach (var c in text)
        {
            if (c is '"' or '\'' or '\\' || char.IsWhiteSpace(c) || c == '\uFEFF')
                return true;
        }
        return false;
    }
}
