using System.Buffers;
using System.Text.Json;
using System.Text.Json.Serialization.Metadata;
using Dg.Core.Credentials;
using Dg.Core.Json;
using Dg.Daemon.Host;
using Dg.Daemon.Sessions;
using Dg.Daemon.State;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Http;

public static class HttpBodies
{
    public const string KeySourceInterim = "unavailable (no key store open)";

    public static DaemonResponse Health(DaemonIdentity identity)
    {
        var buffer = new ArrayBufferWriter<byte>();
        var writer = new JsJsonWriter(buffer);
        writer.BeginObject();
        writer.PropertyName("daemon");
        writer.String("dg-daemon");
        writer.PropertyName("protocolVersion");
        writer.Number(ChatFormat.ProtocolVersion);
        writer.PropertyName("instanceId");
        writer.String(identity.InstanceId);
        writer.PropertyName("daemonId");
        writer.String(identity.DaemonId);
        writer.EndObject();
        return DaemonResponse.Json(buffer.WrittenMemory.ToArray());
    }

    public static DaemonResponse Status(DaemonIdentity identity, MessageFacts facts, int sessionCount = 0, string? extensionVersion = null)
    {
        var buffer = new ArrayBufferWriter<byte>();
        var writer = new JsJsonWriter(buffer);
        writer.BeginObject();
        writer.PropertyName("daemon");
        writer.String("dg-daemon");
        writer.PropertyName("version");
        writer.String(DaemonBuild.PackageVersion);
        writer.PropertyName("instanceId");
        writer.String(identity.InstanceId);
        writer.PropertyName("boundPort");
        writer.Number(identity.Port);
        writer.PropertyName("keySource");
        writer.String(identity.KeySource);
        writer.PropertyName("lastError");
        if (facts.LastError is { } lastError)
            writer.String(lastError);
        else
            writer.Null();
        writer.PropertyName("wslNetworkingMode");
        writer.String(identity.WslNetworkingMode);
        writer.PropertyName("sessionCount");
        writer.Number(sessionCount);
        writer.PropertyName("versions");
        writer.BeginObject();
        writer.PropertyName("package");
        writer.String(DaemonBuild.PackageVersion);
        writer.PropertyName("protocol");
        writer.Number(ChatFormat.ProtocolVersion);
        writer.PropertyName("userVersion");
        writer.Number(identity.UserVersion);
        writer.PropertyName("extension");
        if (extensionVersion is null)
            writer.Null();
        else
            writer.String(extensionVersion);
        writer.EndObject();
        writer.EndObject();
        return DaemonResponse.Json(buffer.WrittenMemory.ToArray());
    }

    public static DaemonResponse Started(SessionRecord record, int port, bool extensionLinked) =>
        Reply(
            new StartedReply(port, record.SessionId, record.Token, record.AgentIdentity, record.FriendlyName, extensionLinked),
            HttpJsonContext.Default.StartedReply,
            []
        );

    public static DaemonResponse Attached(SessionRecord record, int port) =>
        Reply(
            new AttachedReply([new AttachedSession(port, record.SessionId, record.Token, record.AgentIdentity, record.FriendlyName)]),
            HttpJsonContext.Default.AttachedReply,
            []
        );

    public static DaemonResponse Exchanged(SessionRecord record, int port) =>
        Reply(
            new ExchangedReply(port, record.SessionId, record.Token, record.AgentIdentity, record.FriendlyName),
            HttpJsonContext.Default.ExchangedReply,
            HttpAnswers.NoStoreHeader
        );

    public static DaemonResponse Code(string code) =>
        Reply(new CodeReply(new Secret(code)), HttpJsonContext.Default.CodeReply, HttpAnswers.NoStoreHeader);

    public static DaemonResponse Closed(IReadOnlyList<string> sessionIds) =>
        Reply(new ClosedReply(sessionIds), HttpJsonContext.Default.ClosedReply, []);

    public static DaemonResponse LocalSessionList(IReadOnlyList<ProjectedLocalSession> sessions)
    {
        var items = new List<LocalSessionItem>(sessions.Count);
        foreach (var session in sessions)
            items.Add(new LocalSessionItem(session.SessionId, session.Token, session.Cwd, session.AgentIdentity, session.FriendlyName));
        return Reply(new LocalSessionsReply(items), HttpJsonContext.Default.LocalSessionsReply, []);
    }

    private static DaemonResponse Reply<T>(
        T reply,
        JsonTypeInfo<T> info,
        IReadOnlyList<KeyValuePair<string, string>> headers
    ) => DaemonResponse.Json(JsonSerializer.SerializeToUtf8Bytes(reply, info)) with { Headers = headers };
}
