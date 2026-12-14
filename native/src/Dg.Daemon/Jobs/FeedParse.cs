using System.Collections.Immutable;
using System.Text;
using Dg.Core.Json;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Jobs;

public sealed record FeedItem(string Fingerprint, string Title, string? Meta, string? Url);

/// <summary>The parseFeedLines of jobs/parse.ts: one feed item per stdout line.</summary>
public static class FeedParse
{
    public static WireResult<ImmutableArray<FeedItem>> ParseFeedLines(ReadOnlySpan<byte> stdout) => ParseFeedLines(Encoding.UTF8.GetString(stdout));

    public static WireResult<ImmutableArray<FeedItem>> ParseFeedLines(string stdout)
    {
        ArgumentNullException.ThrowIfNull(stdout);
        var items = ImmutableArray.CreateBuilder<FeedItem>();
        var seen = new HashSet<string>(StringComparer.Ordinal);
        var lines = stdout.Split('\n');
        for (var index = 0; index < lines.Length; index++)
        {
            var raw = JsWhiteSpace.Trim(lines[index]);
            if (raw.Length == 0)
                continue;
            var line = index + 1;
            if (!JsJson.TryParse(Encoding.UTF8.GetBytes(raw), out var parsed))
                return Fail($"line {line}: not valid JSON");
            if (parsed is not { Kind: JsKind.Object } record)
                return Fail($"line {line}: expected a JSON object");
            if (Property(record, "id") is not { Kind: JsKind.String } id || id.AsString().Length == 0)
                return Fail($"line {line}: \"id\" must be a non-empty string");
            if (Property(record, "title") is not { Kind: JsKind.String } title || title.AsString().Length == 0)
                return Fail($"line {line}: \"title\" must be a non-empty string");
            if (!TryOptional(Property(record, "meta"), out var meta))
                return Fail($"line {line}: \"meta\" must be a string");
            if (!TryOptional(Property(record, "url"), out var url))
                return Fail($"line {line}: \"url\" must be a string");
            if (seen.Add(id.AsString()))
                items.Add(new FeedItem(id.AsString(), title.AsString(), meta, url));
        }
        return WireResult<ImmutableArray<FeedItem>>.Ok(items.ToImmutable());
    }

    private static WireResult<ImmutableArray<FeedItem>> Fail(string error) => WireResult<ImmutableArray<FeedItem>>.Fail(error);

    private static bool TryOptional(JsValue? value, out string? text)
    {
        text = null;
        if (value is null || value.Kind == JsKind.Null)
            return true;
        if (value.Kind != JsKind.String)
            return false;
        text = value.AsString();
        return true;
    }

    private static JsValue? Property(JsValue record, string key) => record.TryGetProperty(key, out var value) ? value : null;
}
