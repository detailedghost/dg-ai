using System.Text;
using Dg.Core.Json;
using Dg.Daemon.Relay;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Tests.Relay;

public sealed class RelayToolsParityTests
{
    private const string Refusal = "pw --ext result could not be delivered: ";

    private static string Tool(string name = "dg_a", string? description = "\"d\"", string extra = "") =>
        $"{{\"name\":\"{name}\"{(description is null ? "" : $",\"description\":{description}")}{extra}}}";

    private static string Data(string tools) => $"{{\"text\":\"x\",\"tools\":{tools}}}";

    private static string Entries(int count) => $"[{string.Join(',', Enumerable.Range(0, count).Select(index => Tool($"dg_{index}")))}]";

    public static TheoryData<string, string, bool> Rows =>
        new()
        {
            { "empty list", Data("[]"), true },
            { "one entry with all five keys", Data($"[{Tool(extra: ",\"title\":\"T\",\"inputSchema\":\"{}\",\"annotations\":\"{}\"")}]"), true },
            { "100 entries", Data(Entries(100)), true },
            { "101 entries", Data(Entries(101)), false },
            { "null", Data("null"), false },
            { "object", Data("{}"), false },
            { "string", Data("\"dg_a\""), false },
            { "entry that is not an object", Data("[1]"), false },
            { "unknown key", Data($"[{Tool(extra: ",\"extra\":\"x\"")}]"), false },
            { "empty name", Data($"[{Tool(name: "")}]"), false },
            { "name of 129 characters", Data($"[{Tool(name: new string('n', 129))}]"), false },
            { "name of 128 characters", Data($"[{Tool(name: new string('n', 128))}]"), true },
            { "missing description", Data($"[{Tool(description: null)}]"), false },
            { "description that is not a string", Data($"[{Tool(description: "5")}]"), false },
            { "title as a number", Data($"[{Tool(extra: ",\"title\":1")}]"), false },
            { "inputSchema as a number", Data($"[{Tool(extra: ",\"inputSchema\":1")}]"), false },
            { "annotations as a number", Data($"[{Tool(extra: ",\"annotations\":1")}]"), false },
            { "duplicate tools member where the last is valid", $"{{\"text\":\"x\",\"tools\":[{{\"bad\":1}}],\"tools\":[]}}", true },
            { "duplicate tools member where the last is invalid", $"{{\"text\":\"x\",\"tools\":[],\"tools\":[{{\"bad\":1}}]}}", false },
        };

    [Theory]
    [MemberData(nameof(Rows))]
    public void PwExtToolsRules_AgreeOnTheSpanPathAndTheTreePath_AndASpanRefusalEndsInTheTreeText(string row, string data, bool accepted)
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        var frame = Encoding.UTF8.GetBytes(
            $"{{\"type\":\"{PwExtFormat.BrowserResultType}\",\"protocolVersion\":{ChatFormat.ProtocolVersion},\"sessionId\":\"{rig.SessionId}\",\"token\":\"{rig.Session.Token.Reveal()}\",\"requestId\":\"r-1\",\"ok\":true,\"data\":{data}}}"
        );

        var span = RelayInbound.Fast(RelayRaw.Scan(frame), frame, frame);
        var parsed = JsJson.TryParse(frame, out var tree);
        var treeCheck = ChatFrame.Validate(tree);

        Assert.True(parsed, row);
        Assert.Equal(accepted, treeCheck.IsOk);
        Assert.Equal(accepted, span is not null);
        if (span is { } answer)
            Assert.Equal(data, Encoding.UTF8.GetString(answer.Member.Span));

        rig.Post(cli, RelayRig.PwRequest("r-1"));
        rig.PostBytes(extension, frame);

        var result = Assert.Single(rig.Sent(cli, "cli-pw-ext-result"));
        Assert.Equal(accepted, result.GetProperty("ok").GetBoolean());
        if (accepted)
            Assert.Equal(data, result.GetProperty("data").GetRawText());
        else
            Assert.Equal(Refusal + treeCheck.Error, result.GetProperty("error").GetString());
    }
}
