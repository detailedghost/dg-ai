using System.Collections.Immutable;
using System.Globalization;
using Dg.Core.Daemon;
using Dg.Core.Json;

namespace Dg.Daemon.Track;

public sealed record TrackFeed
{
    public required string Id { get; init; }

    public required string Name { get; init; }

    public required string Url { get; init; }

    public string? To { get; init; }

    public int EverySeconds { get; init; } = TrackLimits.MinIntervalSeconds;

    public string? Job { get; init; }

    public string? Etag { get; init; }

    public string? LastModified { get; init; }

    public DateTimeOffset? FetchedAt { get; init; }

    public int Failures { get; init; }

    public bool Baselined { get; init; }

    public ImmutableArray<string> Seen { get; init; } = [];
}

public sealed record TrackFile(
    int Version,
    DateTimeOffset? LastCheckAt,
    ImmutableArray<TrackFeed> Feeds,
    int Next = 1
)
{
    public static TrackFile Empty { get; } = new(1, null, []);

    public TrackFeed? Find(string id)
    {
        foreach (var feed in Feeds)
        {
            if (feed.Id == id)
                return feed;
        }
        return null;
    }

    public TrackFeed? FindUrl(string url)
    {
        foreach (var feed in Feeds)
        {
            if (string.Equals(feed.Url, url, StringComparison.Ordinal))
                return feed;
        }
        return null;
    }

    public string NextId()
    {
        var next = Math.Max(Next, 1);
        foreach (var feed in Feeds)
        {
            if (
                feed.Id.Length > 1
                && feed.Id[0] == 't'
                && int.TryParse(
                    feed.Id.AsSpan(1),
                    NumberStyles.None,
                    CultureInfo.InvariantCulture,
                    out var number
                )
            )
                next = Math.Max(next, number + 1);
        }
        return "t" + next.ToString(CultureInfo.InvariantCulture);
    }

    public int NextIdNumber()
    {
        var id = NextId();
        return int.Parse(id.AsSpan(1), CultureInfo.InvariantCulture);
    }

    public TrackFile Replace(TrackFeed feed)
    {
        var feeds = ImmutableArray.CreateBuilder<TrackFeed>(Feeds.Length);
        foreach (var current in Feeds)
            feeds.Add(current.Id == feed.Id ? feed : current);
        return this with { Feeds = feeds.MoveToImmutable() };
    }

    public TrackFile Without(string id)
    {
        var feeds = ImmutableArray.CreateBuilder<TrackFeed>();
        foreach (var feed in Feeds)
        {
            if (feed.Id != id)
                feeds.Add(feed);
        }
        return this with { Feeds = feeds.ToImmutable() };
    }
}

public sealed class TrackStateException(string message) : Exception(message);

public static class TrackJson
{
    public static TrackFile Parse(ReadOnlySpan<byte> utf8)
    {
        if (!JsJson.TryParse(utf8, out var parsed) || parsed is not { Kind: JsKind.Object } root)
            throw new TrackStateException("track.json is not a JSON object");
        if (
            !root.TryGetProperty("version", out var version)
            || version is not { Kind: JsKind.Number }
        )
            throw new TrackStateException("track.json has no version");
        if (version.AsNumber() != 1)
            throw new TrackStateException(
                $"track.json is version {Shown(version.AsNumber())}; this dg reads version 1"
            );
        var feeds = ImmutableArray.CreateBuilder<TrackFeed>();
        if (root.TryGetProperty("feeds", out var list) && list is { Kind: JsKind.Array })
        {
            foreach (var item in list.Items)
            {
                if (item.Kind != JsKind.Object)
                    throw new TrackStateException("a feed entry must be an object");
                feeds.Add(Feed(item));
            }
        }
        else if (
            root.TryGetProperty("feeds", out list)
            && list is not null
            && list.Kind != JsKind.Null
        )
        {
            throw new TrackStateException("\"feeds\" must be an array");
        }
        var next = 1;
        if (root.TryGetProperty("next_id", out var stored) && stored is { Kind: JsKind.Number })
            next = Math.Max(1, (int)stored.AsNumber());
        return new TrackFile(1, Time(root, "last_check_at"), feeds.ToImmutable(), next);
    }

    public static byte[] Write(TrackFile file)
    {
        ArgumentNullException.ThrowIfNull(file);
        var properties = new List<KeyValuePair<string, JsValue>>
        {
            new("version", JsRecords.Number(file.Version)),
        };
        if (file.LastCheckAt is { } last)
            properties.Add(new("last_check_at", JsRecords.String(Stamp(last))));
        properties.Add(new("next_id", JsRecords.Number(file.Next)));
        var feeds = new List<JsValue>(file.Feeds.Length);
        foreach (var feed in file.Feeds)
            feeds.Add(FeedValue(feed));
        properties.Add(new("feeds", JsRecords.Array(feeds)));
        var bytes = JsJson.Stringify(JsRecords.Object(properties), 2);
        var text = new byte[bytes.Length + 1];
        bytes.CopyTo(text, 0);
        text[^1] = (byte)'\n';
        return text;
    }

    public static string Stamp(DateTimeOffset at) =>
        at.ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", CultureInfo.InvariantCulture);

    public static string EveryText(int seconds)
    {
        if (seconds % 3600 == 0)
            return (seconds / 3600).ToString(CultureInfo.InvariantCulture) + "h";
        if (seconds % 60 == 0)
            return (seconds / 60).ToString(CultureInfo.InvariantCulture) + "m";
        return seconds.ToString(CultureInfo.InvariantCulture) + "s";
    }

    private static JsValue FeedValue(TrackFeed feed)
    {
        var properties = new List<KeyValuePair<string, JsValue>>
        {
            new("id", JsRecords.String(feed.Id)),
            new("name", JsRecords.String(feed.Name)),
            new("url", JsRecords.String(feed.Url)),
        };
        if (feed.To is not null)
            properties.Add(new("to", JsRecords.String(feed.To)));
        properties.Add(new("every_s", JsRecords.Number(feed.EverySeconds)));
        if (feed.Job is not null)
            properties.Add(new("job", JsRecords.String(feed.Job)));
        var http = new List<KeyValuePair<string, JsValue>>();
        if (feed.Etag is not null)
            http.Add(new("etag", JsRecords.String(feed.Etag)));
        if (feed.LastModified is not null)
            http.Add(new("last_modified", JsRecords.String(feed.LastModified)));
        if (feed.FetchedAt is { } fetched)
            http.Add(new("fetched_at", JsRecords.String(Stamp(fetched))));
        if (http.Count > 0)
            properties.Add(new("http", JsRecords.Object(http)));
        properties.Add(new("failures", JsRecords.Number(feed.Failures)));
        properties.Add(new("baselined", JsRecords.Bool(feed.Baselined)));
        properties.Add(new("seen", JsRecords.Strings(feed.Seen)));
        return JsRecords.Object(properties);
    }

    private static TrackFeed Feed(JsValue item)
    {
        var id = Required(item, "id");
        var url = Required(item, "url");
        var http =
            item.TryGetProperty("http", out var body) && body is { Kind: JsKind.Object }
                ? body
                : null;
        return new TrackFeed
        {
            Id = id,
            Name = Optional(item, "name") ?? url,
            Url = url,
            To = Optional(item, "to"),
            EverySeconds = Math.Max(
                TrackLimits.MinIntervalSeconds,
                Int(item, "every_s", TrackLimits.MinIntervalSeconds)
            ),
            Job = Optional(item, "job"),
            Etag = http is null ? null : Optional(http, "etag"),
            LastModified = http is null ? null : Optional(http, "last_modified"),
            FetchedAt = http is null ? null : Time(http, "fetched_at"),
            Failures = Int(item, "failures", 0),
            Baselined = Bool(item, "baselined"),
            Seen = Strings(item, "seen"),
        };
    }

    private static string Required(JsValue item, string name) =>
        Optional(item, name) ?? throw new TrackStateException($"a feed is missing \"{name}\"");

    private static string? Optional(JsValue item, string name)
    {
        if (!item.TryGetProperty(name, out var value) || value is null || value.Kind == JsKind.Null)
            return null;
        if (value.Kind != JsKind.String)
            throw new TrackStateException($"\"{name}\" must be a string");
        var text = value.AsString();
        return text.Length == 0 ? null : text;
    }

    private static int Int(JsValue item, string name, int fallback)
    {
        if (!item.TryGetProperty(name, out var value) || value is null || value.Kind == JsKind.Null)
            return fallback;
        if (value.Kind != JsKind.Number)
            throw new TrackStateException($"\"{name}\" must be a number");
        var number = value.AsNumber();
        if (number < 0 || number > int.MaxValue || number != Math.Truncate(number))
            throw new TrackStateException($"\"{name}\" must be a whole number");
        return (int)number;
    }

    private static bool Bool(JsValue item, string name)
    {
        if (!item.TryGetProperty(name, out var value) || value is null || value.Kind == JsKind.Null)
            return false;
        if (value.Kind != JsKind.Boolean)
            throw new TrackStateException($"\"{name}\" must be a boolean");
        return value.AsBoolean();
    }

    private static ImmutableArray<string> Strings(JsValue item, string name)
    {
        if (!item.TryGetProperty(name, out var value) || value is null || value.Kind == JsKind.Null)
            return [];
        if (value.Kind != JsKind.Array)
            throw new TrackStateException($"\"{name}\" must be an array");
        var items = ImmutableArray.CreateBuilder<string>(value.Items.Count);
        foreach (var entry in value.Items)
        {
            if (entry.Kind != JsKind.String || entry.AsString().Length == 0)
                throw new TrackStateException($"\"{name}\" must be strings");
            items.Add(entry.AsString());
        }
        return items.MoveToImmutable();
    }

    private static DateTimeOffset? Time(JsValue item, string name)
    {
        var text = Optional(item, name);
        if (text is null)
            return null;
        if (
            !DateTimeOffset.TryParse(
                text,
                CultureInfo.InvariantCulture,
                DateTimeStyles.RoundtripKind,
                out var at
            )
        )
            throw new TrackStateException($"\"{name}\" is not a time");
        return at.ToUniversalTime();
    }

    private static string Shown(double number) =>
        number == Math.Truncate(number)
            ? ((long)number).ToString(CultureInfo.InvariantCulture)
            : number.ToString(CultureInfo.InvariantCulture);
}
