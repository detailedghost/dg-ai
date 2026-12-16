using System.Text;
using Dg.Core.Json;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Tests.Relay;

public sealed class PwExtEscapedImageTests
{
    private const string Prefix = "data:image/png;base64,";
    private const string Refusal = "pw --ext result could not be delivered: ";

    public static TheoryData<string, string> Accepted =>
        new()
        {
            { "AAA\\/BBB", "AAA/BBB" },
            { "AAA\\u002BBBB", "AAA+BBB" },
            { "\\u0041AA", "AAA" },
            { "AA\\u003D", "AA=" },
        };

    public static TheoryData<string, string?> Rejected =>
        new()
        {
            { "data:image/png;base64,AA\\u0021BB", "data:image/png;base64,AA!BB" },
            { "data:image/png;base64,\\u003DAAA", "data:image/png;base64,=AAA" },
            { "data:image/png;base64,AA=\\u0041", "data:image/png;base64,AA=A" },
            { "\\u0044ATA:image/png;base64,AA", "DATA:image/png;base64,AA" },
            { "data:image/\\u0067if;base64,AA", "data:image/gif;base64,AA" },
            { "data:\\u0069mage/png;base64,", "data:image/png;base64," },
            { "data:image/png;base64,AA\\ud800", null },
        };

    private static string? Refused(string imageBody)
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.PwRequest("r-1"));

        rig.PostBytes(extension, rig.PwImageAnswer("r-1", imageBody));

        var answer = Assert.Single(rig.Sent(cli, "cli-pw-ext-result"));
        return answer.GetProperty("ok").GetBoolean() ? null : answer.GetProperty("error").GetString();
    }

    private static string? TreeError(string imageBody) =>
        PwExtFormat.ResponseError(JsJson.Parse(Encoding.UTF8.GetBytes($"{{\"text\":\"x\",\"image\":\"{imageBody}\"}}")));

    [Theory]
    [MemberData(nameof(Accepted))]
    public void PwExtAnswer_WithAnEscapedBase64Character_IsDeliveredWithTheDecodedImage(string escaped, string decoded)
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.PwRequest("r-1"));

        rig.PostBytes(extension, rig.PwImageAnswer("r-1", Prefix + escaped));

        var answer = Assert.Single(rig.Sent(cli, "cli-pw-ext-result"));
        Assert.True(answer.GetProperty("ok").GetBoolean(), answer.GetRawText());
        Assert.Equal(Prefix + decoded, answer.GetProperty("data").GetProperty("image").GetString());
        Assert.Equal(0, rig.InvalidFrames(extension));
    }

    [Theory]
    [MemberData(nameof(Rejected))]
    public void PwExtAnswer_WithAnEscapedImageThatIsNotAValidDataUrl_IsRefusedLikeTheUnescapedForm(string escaped, string? unescaped)
    {
        var refusal = Refused(escaped);

        Assert.NotNull(refusal);
        Assert.StartsWith(Refusal, refusal, StringComparison.Ordinal);
        if (unescaped is not null)
            Assert.Equal(Refused(unescaped), refusal);
    }

    [Theory]
    [MemberData(nameof(Accepted))]
    public void ResponseError_OnADecodedTreeImage_AcceptsWhatTheEscapedFormAccepts(string escaped, string decoded)
    {
        Assert.Null(TreeError(Prefix + escaped));
        Assert.Null(TreeError(Prefix + decoded));
    }

    [Theory]
    [MemberData(nameof(Rejected))]
    public void ResponseError_OnADecodedTreeImage_RefusesWhatTheEscapedFormRefuses(string escaped, string? unescaped)
    {
        var tree = TreeError(escaped);

        Assert.NotNull(tree);
        if (unescaped is not null)
            Assert.Equal(TreeError(unescaped), tree);
        Assert.EndsWith(tree, Refused(escaped), StringComparison.Ordinal);
    }
}
