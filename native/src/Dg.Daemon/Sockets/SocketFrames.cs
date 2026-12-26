using System.Buffers;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Dg.Core.Credentials;
using Dg.Core.Json;
using Dg.Daemon.Sessions;
using Dg.Daemon.State;
using Dg.Daemon.Store;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Sockets;

internal static class SocketFrames
{
    private const int GroupLabelLength = 33;
    private const int GroupKeyLength = 16;

    public static byte[] Error(string sessionId, string message, string? code = null) =>
        JsonSerializer.SerializeToUtf8Bytes(
            new ErrorFrame
            {
                SessionId = sessionId,
                Message = message,
                Code = code,
            },
            WireJsonContext.Default.ErrorFrame
        );

    public static byte[] Ack(string sessionId, string messageId) =>
        JsonSerializer.SerializeToUtf8Bytes(
            new AckFrame { SessionId = sessionId, MessageId = messageId },
            WireJsonContext.Default.AckFrame
        );

    public static byte[] AgentMessage(string sessionId, string body) =>
        JsonSerializer.SerializeToUtf8Bytes(
            new AgentMessageFrame { SessionId = sessionId, Body = body },
            WireJsonContext.Default.AgentMessageFrame
        );

    public static byte[] Progress(string sessionId, string state) =>
        JsonSerializer.SerializeToUtf8Bytes(
            new ProgressFrame { SessionId = sessionId, State = state },
            WireJsonContext.Default.ProgressFrame
        );

    public static byte[] SessionClosed(string sessionId) =>
        JsonSerializer.SerializeToUtf8Bytes(
            new SessionClosedFrame { SessionId = sessionId },
            WireJsonContext.Default.SessionClosedFrame
        );

    public static byte[] SessionDisconnected(string sessionId) =>
        JsonSerializer.SerializeToUtf8Bytes(
            new SessionDisconnectedFrame { SessionId = sessionId },
            WireJsonContext.Default.SessionDisconnectedFrame
        );

    public static byte[] SessionPending(string requesterSessionId, SessionRecord created) =>
        JsonSerializer.SerializeToUtf8Bytes(
            new SessionPendingFrame
            {
                SessionId = requesterSessionId,
                NewSession = new NewSession { SessionId = created.SessionId, Token = created.Token },
            },
            WireJsonContext.Default.SessionPendingFrame
        );

    public static byte[] ConfigError(string sessionId, string key, string error) =>
        JsonSerializer.SerializeToUtf8Bytes(
            new ConfigResultFrame
            {
                SessionId = sessionId,
                Key = key,
                Error = error,
            },
            WireJsonContext.Default.ConfigResultFrame
        );

    public static byte[] ConfigValue(string sessionId, string key, string value)
    {
        var buffer = new ArrayBufferWriter<byte>();
        new JsJsonWriter(buffer).String(value);
        return JsonSerializer.SerializeToUtf8Bytes(
            new ConfigResultFrame
            {
                SessionId = sessionId,
                Key = key,
                Value = JsJson.Parse(buffer.WrittenSpan),
            },
            WireJsonContext.Default.ConfigResultFrame
        );
    }

    public static string PhiSitesKey(PhiSitesRead read) => read.Unreadable ? "!" : $"={string.Join('\n', read.Sites)}";

    public static byte[] PhiSites(string sessionId, PhiSitesRead read) =>
        JsonSerializer.SerializeToUtf8Bytes(
            new PhiSitesFrame { SessionId = sessionId, Sites = read.Unreadable ? [] : read.Sites, Readable = !read.Unreadable },
            WireJsonContext.Default.PhiSitesFrame
        );

    public static byte[] SessionList(string sessionId, SessionsState sessions)
    {
        var active = sessions.List();
        var items = new List<Wire.SessionSummary>(active.Count);
        foreach (var summary in active)
        {
            items.Add(
                new Wire.SessionSummary
                {
                    SessionId = summary.SessionId,
                    AgentIdentity = summary.AgentIdentity,
                    FriendlyName = summary.FriendlyName,
                    Role = summary.Role,
                    Presence = summary.Presence,
                    Workset = summary.Workset,
                }
            );
        }
        return JsonSerializer.SerializeToUtf8Bytes(
            new SessionListFrame { SessionId = sessionId, Sessions = items },
            WireJsonContext.Default.SessionListFrame
        );
    }

    public static byte[] SessionAdopt(SessionRecord record, int port, string daemonId) =>
        JsonSerializer.SerializeToUtf8Bytes(
            new SessionAdoptFrame
            {
                Bootstrap = new SessionAdoptBootstrap
                {
                    Port = port,
                    SessionId = record.SessionId,
                    Token = record.Token,
                    AgentIdentity = record.AgentIdentity,
                    FriendlyName = record.FriendlyName,
                    DaemonId = daemonId,
                    GroupKey = GroupKey(record.Cwd, record.AgentIdentity),
                    GroupLabel = GroupLabel(record.Cwd, record.FriendlyName),
                },
            },
            WireJsonContext.Default.SessionAdoptFrame
        );

    public static string GroupKey(string cwd, string agentIdentity) =>
        Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes($"{cwd}\0{agentIdentity}")))[..GroupKeyLength];

    public static string GroupLabel(string cwd, string friendlyName)
    {
        var label = $"{friendlyName} · {Basename(cwd)}";
        return label.Length > GroupLabelLength ? label[..GroupLabelLength] : label;
    }

    public static int HistoryOverheadBytes(string sessionId)
    {
        var buffer = new ArrayBufferWriter<byte>(128);
        WriteHistoryHead(new JsJsonWriter(buffer), sessionId);
        return buffer.WrittenCount;
    }

    public static byte[] HistoryResponse(string sessionId, IReadOnlyList<PeekedMessage> messages)
    {
        var buffer = new ArrayBufferWriter<byte>(256);
        var writer = new JsJsonWriter(buffer);
        WriteHistoryHead(writer, sessionId, messages);
        return buffer.WrittenSpan.ToArray();
    }

    public static long PeekedMessageBytes(PeekedMessage message)
    {
        var buffer = new ArrayBufferWriter<byte>(256);
        WritePeeked(new JsJsonWriter(buffer), message);
        return buffer.WrittenCount;
    }

    private static void WriteHistoryHead(JsJsonWriter writer, string sessionId, IReadOnlyList<PeekedMessage>? messages = null)
    {
        writer.BeginObject();
        writer.PropertyName("sessionId");
        writer.String(sessionId);
        writer.PropertyName("protocolVersion");
        writer.Number(ChatFormat.ProtocolVersion);
        writer.PropertyName("type");
        writer.String("history-response");
        writer.PropertyName("messages");
        writer.BeginArray();
        if (messages is not null)
        {
            foreach (var message in messages)
                WritePeeked(writer, message);
        }
        writer.EndArray();
        writer.EndObject();
    }

    private static void WritePeeked(JsJsonWriter writer, PeekedMessage message)
    {
        writer.BeginObject();
        writer.PropertyName("seq");
        writer.Number(message.Seq);
        writer.PropertyName("id");
        writer.String(message.Id);
        writer.PropertyName("role");
        writer.String(message.Role);
        writer.PropertyName("body");
        writer.String(message.Body);
        writer.PropertyName("createdAt");
        writer.String(message.CreatedAt);
        if (message.AttachmentId is { } attachment)
        {
            writer.PropertyName("attachmentId");
            writer.String(attachment);
        }
        if (message.SubagentName is { } subagent)
        {
            writer.PropertyName("subagentName");
            writer.String(subagent);
        }
        writer.EndObject();
    }

    private static string Basename(string cwd)
    {
        var trimmed = cwd.Length > 1 ? cwd.TrimEnd('/', '\\') : cwd;
        var cut = trimmed.LastIndexOfAny(['/', '\\']);
        return cut < 0 ? trimmed : trimmed[(cut + 1)..];
    }
}
