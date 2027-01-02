using System.Buffers;
using Dg.Core.Json;
using Dg.Daemon.Store;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Sockets;

public abstract record ACliFrame;

public sealed record CliRecvFrame(bool Block, double TimeoutMs) : ACliFrame;

public sealed record CliAckFrame(string ClaimId) : ACliFrame;

public sealed record CliSendFrame(string Body, string? To) : ACliFrame;

public sealed record CliProgressFrame(string State) : ACliFrame;

public sealed record CliNoticeClaimFrame : ACliFrame;

public sealed record CliNoticeReleaseFrame : ACliFrame;

public sealed record CliPublishFrame(JsValue Commands, JsValue? Subagents) : ACliFrame;

internal static class CliFrames
{
    public const int RecvMaxTimeoutMs = 300_000;
    public const int RecvDefaultTimeoutMs = 30_000;
    public const int RecvBackstopPollMs = 5_000;
    public const int ManifestBroadcastDelayMs = 25;

    public static ACliFrame? Read(JsValue parsed)
    {
        if (parsed is not { Kind: JsKind.Object } || Member(parsed, "type") is not { Kind: JsKind.String } type)
            return null;
        return type.AsString() switch
        {
            "cli-recv" => Recv(parsed),
            "cli-ack" => Member(parsed, "claimId") is { Kind: JsKind.String } claim && claim.AsString().Length > 0 ? new CliAckFrame(claim.AsString()) : null,
            "cli-send" => Send(parsed),
            "cli-progress" => Member(parsed, "state") is { Kind: JsKind.String } state && state.AsString() is "running" or "awaiting-input"
                ? new CliProgressFrame(state.AsString())
                : null,
            "cli-notice-claim" => new CliNoticeClaimFrame(),
            "cli-notice-release" => new CliNoticeReleaseFrame(),
            "cli-manifest-publish" => Publish(parsed),
            var other => Dg.Daemon.Overwatch.OverwatchCli.Read(other, parsed),
        };
    }

    private static JsValue? Member(JsValue value, string name) => value.TryGetProperty(name, out var member) ? member : null;

    private static CliRecvFrame? Recv(JsValue parsed)
    {
        if (Member(parsed, "block") is not { Kind: JsKind.Boolean } block)
            return null;
        if (Member(parsed, "timeoutMs") is not { } timeout)
            return new CliRecvFrame(block.AsBoolean(), RecvDefaultTimeoutMs);
        return timeout is { Kind: JsKind.Number } && timeout.AsNumber() is var ms && double.IsFinite(ms) && ms >= 0 && ms <= RecvMaxTimeoutMs
            ? new CliRecvFrame(block.AsBoolean(), ms)
            : null;
    }

    private static CliSendFrame? Send(JsValue parsed)
    {
        if (Member(parsed, "body") is not { Kind: JsKind.String } body)
            return null;
        if (Member(parsed, "to") is not { } to)
            return new CliSendFrame(body.AsString(), null);
        return to is { Kind: JsKind.String } && JsWhiteSpace.Trim(to.AsString()).Length > 0 ? new CliSendFrame(body.AsString(), to.AsString()) : null;
    }

    private static CliPublishFrame? Publish(JsValue parsed)
    {
        var commands = Member(parsed, "commands");
        if (ChatFormat.ValidateCommandManifest(commands) is not { IsOk: true })
            return null;
        if (Member(parsed, "subagents") is not { } subagents)
            return new CliPublishFrame(commands!, null);
        if (subagents.Kind != JsKind.Array)
            return null;
        for (var i = 0; i < subagents.Items.Count; i++)
        {
            if (!ChatFormat.ValidateProtoIdentifier(subagents.Items[i], $"subagents[{i}]").IsOk)
                return null;
        }
        return new CliPublishFrame(commands!, subagents);
    }

    public static byte[] NoticeClaimResult(bool notify) =>
        notify
            ? """{"type":"cli-notice-claim-result","notify":true}"""u8.ToArray()
            : """{"type":"cli-notice-claim-result","notify":false}"""u8.ToArray();

    public static byte[] RecvResult(string outcome) => Write(outcome, static _ => { });

    public static byte[] Delivered(ClaimedMessage message) =>
        Write(
            "delivered",
            writer =>
            {
                writer.PropertyName("claimId");
                writer.String(message.ClaimId);
                writer.PropertyName("seq");
                writer.Number(message.Seq);
                writer.PropertyName("id");
                writer.String(message.Id);
                writer.PropertyName("sessionId");
                writer.String(message.SessionId);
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
            }
        );

    public static byte[] Delivered(ClaimedAgentMessage message) =>
        Write(
            "delivered",
            writer =>
            {
                writer.PropertyName("claimId");
                writer.String(message.ClaimId);
                writer.PropertyName("seq");
                writer.Number(message.Seq);
                writer.PropertyName("id");
                writer.String(message.Id);
                writer.PropertyName("role");
                writer.String("agent");
                writer.PropertyName("from");
                writer.String(message.From);
                writer.PropertyName("to");
                writer.String(message.To);
                writer.PropertyName("body");
                writer.String(message.Body);
                writer.PropertyName("createdAt");
                writer.String(message.CreatedAt);
            }
        );

    private static byte[] Write(string outcome, Action<JsJsonWriter> message)
    {
        var buffer = new ArrayBufferWriter<byte>(256);
        var writer = new JsJsonWriter(buffer);
        writer.BeginObject();
        writer.PropertyName("type");
        writer.String("cli-recv-result");
        writer.PropertyName("outcome");
        writer.String(outcome);
        if (outcome == "delivered")
        {
            writer.PropertyName("message");
            writer.BeginObject();
            message(writer);
            writer.EndObject();
        }
        writer.EndObject();
        return buffer.WrittenSpan.ToArray();
    }

    public static byte[] ManifestPublish(ManifestBroadcast broadcast)
    {
        var buffer = new ArrayBufferWriter<byte>(512);
        var writer = new JsJsonWriter(buffer);
        writer.BeginObject();
        writer.PropertyName("sessionId");
        writer.String(broadcast.SessionId);
        writer.PropertyName("protocolVersion");
        writer.Number(ChatFormat.ProtocolVersion);
        writer.PropertyName("type");
        writer.String("manifest-publish");
        writer.PropertyName("commands");
        writer.Value(broadcast.Commands);
        if (broadcast.Subagents is { } subagents)
        {
            writer.PropertyName("subagents");
            writer.Value(subagents);
        }
        writer.EndObject();
        return buffer.WrittenSpan.ToArray();
    }
}
