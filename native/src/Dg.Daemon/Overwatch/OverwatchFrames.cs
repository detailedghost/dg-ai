using System.Buffers;
using Dg.Core.Json;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Overwatch;

/// <summary>Outbound overwatch frames and bodies in the Bun key order.</summary>
internal static class OverwatchFrames
{
    public static byte[] Board(OverwatchBoard board) => Write(writer => WriteBoard(writer, board));

    public static byte[] State(OverwatchBoard board) =>
        Write(writer =>
        {
            writer.BeginObject();
            Envelope(writer, "overwatch-state");
            writer.PropertyName("board");
            WriteBoard(writer, board);
            writer.EndObject();
        });

    public static byte[] Open(string requestId) =>
        Write(writer =>
        {
            writer.BeginObject();
            Envelope(writer, "overwatch-open");
            writer.PropertyName("requestId");
            writer.String(requestId);
            writer.EndObject();
        });

    public static byte[] MutationResult(string operation, OverwatchBoard board) =>
        Write(writer =>
        {
            writer.BeginObject();
            writer.PropertyName("type");
            writer.String("cli-overwatch-mutation-result");
            writer.PropertyName("operation");
            writer.String(operation);
            writer.PropertyName("board");
            WriteBoard(writer, board);
            writer.EndObject();
        });

    public static byte[] SnapshotResult(OverwatchBoard board) =>
        Write(writer =>
        {
            writer.BeginObject();
            writer.PropertyName("type");
            writer.String("cli-overwatch-snapshot-result");
            writer.PropertyName("board");
            WriteBoard(writer, board);
            writer.EndObject();
        });

    public static byte[] OpenResult() =>
        Write(writer =>
        {
            writer.BeginObject();
            writer.PropertyName("type");
            writer.String("cli-overwatch-open-result");
            writer.EndObject();
        });

    public static string BoardChanged(string mutatedBySessionId) =>
        Text(writer =>
        {
            writer.BeginObject();
            writer.PropertyName("overwatch");
            writer.BeginObject();
            writer.PropertyName("event");
            writer.String("board-changed");
            writer.PropertyName("mutatedBySessionId");
            writer.String(mutatedBySessionId);
            writer.EndObject();
            writer.EndObject();
        });

    public static string Action(string chat, string action, string? note) =>
        Text(writer =>
        {
            writer.BeginObject();
            writer.PropertyName("overwatch");
            writer.BeginObject();
            writer.PropertyName("chat");
            writer.String(chat);
            writer.PropertyName("action");
            writer.String(action);
            if (note is not null)
            {
                writer.PropertyName("note");
                writer.String(note);
            }
            writer.EndObject();
            writer.EndObject();
        });

    public static byte[] Ok() => """{"ok":true}"""u8.ToArray();

    private static void Envelope(JsJsonWriter writer, string type)
    {
        writer.PropertyName("sessionId");
        writer.String(ChatFormat.OverwatchSessionId);
        writer.PropertyName("protocolVersion");
        writer.Number(ChatFormat.ProtocolVersion);
        writer.PropertyName("type");
        writer.String(type);
    }

    private static void WriteBoard(JsJsonWriter writer, OverwatchBoard board)
    {
        writer.BeginObject();
        Optional(writer, "goLive", board.GoLive);
        Optional(writer, "goNoGo", board.GoNoGo);
        writer.PropertyName("lanes");
        writer.BeginArray();
        foreach (var lane in board.Lanes)
            WriteLaneTo(writer, lane);
        writer.EndArray();
        writer.PropertyName("merges");
        writer.BeginArray();
        foreach (var merge in board.Merges)
        {
            writer.BeginObject();
            writer.PropertyName("mr");
            writer.String(merge.Mr);
            writer.PropertyName("title");
            writer.String(merge.Title);
            writer.PropertyName("at");
            writer.String(merge.At);
            writer.EndObject();
        }
        writer.EndArray();
        writer.EndObject();
    }

    public static void WriteLaneTo(JsJsonWriter writer, OverwatchLane lane)
    {
        writer.BeginObject();
        writer.PropertyName("chat");
        writer.String(lane.Chat);
        writer.PropertyName("task");
        writer.String(lane.Task);
        writer.PropertyName("stage");
        writer.String(lane.Stage);
        Optional(writer, "mr", lane.Mr);
        Optional(writer, "eta", lane.Eta);
        Optional(writer, "next", lane.Next);
        Optional(writer, "url", lane.Url);
        writer.PropertyName("kind");
        writer.String(lane.Kind);
        writer.PropertyName("publisher");
        writer.String(lane.Publisher);
        writer.PropertyName("updatedAt");
        writer.String(lane.UpdatedAt);
        writer.EndObject();
    }

    private static void Optional(JsJsonWriter writer, string name, string? value)
    {
        if (value is null)
            return;
        writer.PropertyName(name);
        writer.String(value);
    }

    private static byte[] Write(Action<JsJsonWriter> body)
    {
        var buffer = new ArrayBufferWriter<byte>(512);
        body(new JsJsonWriter(buffer));
        return buffer.WrittenSpan.ToArray();
    }

    private static string Text(Action<JsJsonWriter> body) => System.Text.Encoding.UTF8.GetString(Write(body));
}
