using System.Buffers;
using System.Collections.Immutable;
using Dg.Core.Json;
using Dg.Daemon.Jobs;

namespace Dg.Daemon.Tests.Jobs;

internal static class JobProjection
{
    public static string Of(ParsedJob job)
    {
        var buffer = new ArrayBufferWriter<byte>();
        var writer = new JsJsonWriter(buffer);
        Write(ref writer, job);
        return System.Text.Encoding.UTF8.GetString(buffer.WrittenSpan);
    }

    public static string Of(IEnumerable<ParsedJob> jobs) => "[" + string.Join(",", jobs.Select(Of)) + "]";

    private static void Write(ref JsJsonWriter writer, ParsedJob job)
    {
        writer.BeginObject();
        if (job is not AParsedJob { Entry: var entry })
        {
            writer.PropertyName("ok");
            writer.Bool(false);
            writer.PropertyName("name");
            writer.String(job.Name);
            writer.PropertyName("error");
            writer.String(((RejectedJob)job).Error);
            writer.EndObject();
            return;
        }
        writer.PropertyName("ok");
        writer.Bool(true);
        writer.PropertyName("name");
        writer.String(job.Name);
        writer.PropertyName("mode");
        writer.String(entry.Mode);
        Optional(ref writer, "schedule", entry.Schedule);
        Optional(ref writer, "every", entry.Every);
        List(ref writer, "argv", entry.Argv);
        writer.PropertyName("cwd");
        writer.String(entry.Cwd);
        writer.PropertyName("enabled");
        writer.Bool(entry.Enabled);
        writer.PropertyName("feed");
        writer.Bool(entry.Feed);
        Optional(ref writer, "notify", entry.Notify);
        if (entry.TimeoutMs is { } timeout)
        {
            writer.PropertyName("timeoutMs");
            writer.Number(timeout);
        }
        List(ref writer, "credentials", entry.Credentials);
        Optional(ref writer, "envFile", entry.EnvFile);
        List(ref writer, "passEnv", entry.PassEnv);
        writer.PropertyName("stopTimeoutMs");
        writer.Number(entry.StopTimeoutMs);
        Optional(ref writer, "grant", entry.Grant);
        writer.PropertyName("credentialEnv");
        writer.BeginObject();
        foreach (var (name, credential) in entry.CredentialEnv)
        {
            writer.PropertyName(name);
            writer.String(credential);
        }
        writer.EndObject();
        writer.EndObject();
    }

    private static void Optional(ref JsJsonWriter writer, string name, string? value)
    {
        if (value is null)
            return;
        writer.PropertyName(name);
        writer.String(value);
    }

    private static void List(ref JsJsonWriter writer, string name, ImmutableArray<string> values)
    {
        writer.PropertyName(name);
        writer.BeginArray();
        foreach (var value in values)
            writer.String(value);
        writer.EndArray();
    }
}

internal static class JobDeclarationProjection
{
    public static string Of(Dg.Daemon.Wire.WireResult<Declaration> parsed)
    {
        var buffer = new ArrayBufferWriter<byte>();
        var writer = new JsJsonWriter(buffer);
        writer.BeginObject();
        writer.PropertyName("ok");
        writer.Bool(parsed.IsOk);
        if (!parsed.IsOk)
        {
            writer.PropertyName("error");
            writer.String(parsed.Error!);
            writer.EndObject();
            return System.Text.Encoding.UTF8.GetString(buffer.WrittenSpan);
        }
        var declaration = parsed.Value;
        writer.PropertyName("jobs");
        writer.BeginArray();
        foreach (var job in declaration.Jobs)
        {
            writer.BeginObject();
            writer.PropertyName("name");
            writer.String(job.Name);
            writer.PropertyName("entry");
            writer.Value(job.Entry);
            writer.EndObject();
        }
        writer.EndArray();
        writer.PropertyName("credentials");
        writer.Value(declaration.Credentials);
        writer.PropertyName("requires");
        writer.BeginArray();
        foreach (var name in declaration.Requires)
            writer.String(name);
        writer.EndArray();
        if (declaration.Build is { } build)
        {
            writer.PropertyName("build");
            writer.BeginArray();
            foreach (var part in build)
                writer.String(part);
            writer.EndArray();
        }
        writer.EndObject();
        return System.Text.Encoding.UTF8.GetString(buffer.WrittenSpan);
    }
}

internal static class SetupAnswerProjection
{
    public static string Of(Dg.Daemon.Wire.WireResult<IReadOnlyDictionary<string, SetupAnswer>> parsed)
    {
        var buffer = new ArrayBufferWriter<byte>();
        var writer = new JsJsonWriter(buffer);
        writer.BeginObject();
        writer.PropertyName("ok");
        writer.Bool(parsed.IsOk);
        if (!parsed.IsOk)
        {
            writer.PropertyName("error");
            writer.String(parsed.Error!);
            writer.EndObject();
            return System.Text.Encoding.UTF8.GetString(buffer.WrittenSpan);
        }
        writer.PropertyName("answers");
        writer.BeginObject();
        foreach (var (name, answer) in parsed.Value)
        {
            writer.PropertyName(name);
            writer.BeginObject();
            writer.PropertyName("kind");
            writer.String(answer.Kind);
            if (answer.Value is { } value)
            {
                writer.PropertyName("value");
                writer.String(value.Reveal());
            }
            if (answer.Profile is { } profile)
            {
                writer.PropertyName("profile");
                writer.String(profile);
            }
            if (answer.Meta is { } meta)
            {
                writer.PropertyName("meta");
                writer.Value(meta);
            }
            if (answer.ExpiresAt is { } expires)
            {
                writer.PropertyName("expiresAt");
                writer.String(expires);
            }
            writer.EndObject();
        }
        writer.EndObject();
        writer.EndObject();
        return System.Text.Encoding.UTF8.GetString(buffer.WrittenSpan);
    }
}

internal static class FeedProjection
{
    public static string Of(Dg.Daemon.Wire.WireResult<ImmutableArray<FeedItem>> parsed)
    {
        var buffer = new ArrayBufferWriter<byte>();
        var writer = new JsJsonWriter(buffer);
        writer.BeginObject();
        writer.PropertyName("ok");
        writer.Bool(parsed.IsOk);
        if (!parsed.IsOk)
        {
            writer.PropertyName("error");
            writer.String(parsed.Error!);
            writer.EndObject();
            return System.Text.Encoding.UTF8.GetString(buffer.WrittenSpan);
        }
        writer.PropertyName("items");
        writer.BeginArray();
        foreach (var item in parsed.Value)
        {
            writer.BeginObject();
            writer.PropertyName("fingerprint");
            writer.String(item.Fingerprint);
            writer.PropertyName("title");
            writer.String(item.Title);
            if (item.Meta is { } meta)
            {
                writer.PropertyName("meta");
                writer.String(meta);
            }
            if (item.Url is { } url)
            {
                writer.PropertyName("url");
                writer.String(url);
            }
            writer.EndObject();
        }
        writer.EndArray();
        writer.EndObject();
        return System.Text.Encoding.UTF8.GetString(buffer.WrittenSpan);
    }
}

internal static class SourceProjection
{
    public static string Of(IReadOnlyDictionary<string, SourceRecord> registry)
    {
        var buffer = new ArrayBufferWriter<byte>();
        var writer = new JsJsonWriter(buffer);
        writer.BeginObject();
        foreach (var (name, record) in registry)
        {
            writer.PropertyName(name);
            writer.Value(JobSources.ToJson(record));
        }
        writer.EndObject();
        return System.Text.Encoding.UTF8.GetString(buffer.WrittenSpan);
    }
}
