using System.Text;
using System.Text.Json.Nodes;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Tests.Relay;

public sealed class RelayAllocationTests(ITestOutputHelper output)
{
    private const int Iterations = 12;
    private const int Warmup = 3;
    private const double BufferAllowance = 1.5;

    private static string Preview(int chars)
    {
        const string prefix = "data:image/png;base64,";
        return prefix + new string('A', chars - prefix.Length);
    }

    private static byte[][] Frames(Func<string, string> frameOf) =>
        [.. Enumerable.Range(0, Iterations + Warmup).Select(index => Encoding.UTF8.GetBytes(frameOf($"probe-{index}")))];

    public enum ToolsRow
    {
        EmptyTools,
        SmallTools,
        PayloadSizeInputSchemaWithoutImage,
    }

    private static JsonObject MaximumAnswer(ToolsRow row) =>
        row switch
        {
            ToolsRow.EmptyTools => new JsonObject
            {
                ["text"] = new string('t', PwExtFormat.MaxTextChars),
                ["image"] = Preview(PwExtFormat.MaxImageChars),
                ["tools"] = new JsonArray(),
            },
            ToolsRow.SmallTools => new JsonObject
            {
                ["text"] = new string('t', PwExtFormat.MaxTextChars),
                ["image"] = Preview(PwExtFormat.MaxImageChars),
                ["tools"] = new JsonArray(
                    new JsonObject { ["name"] = "dg_one", ["description"] = "first tool" },
                    new JsonObject { ["name"] = "dg_two", ["title"] = "Two", ["description"] = "second tool", ["inputSchema"] = "{\"type\":\"object\"}", ["annotations"] = "{}" },
                    new JsonObject { ["name"] = "dg_three", ["description"] = "" }
                ),
            },
            _ => new JsonObject
            {
                ["text"] = "x",
                ["tools"] = new JsonArray(new JsonObject { ["name"] = "dg_big", ["description"] = "large schema", ["inputSchema"] = new string('s', 800_000) }),
            },
        };

    [Theory]
    [InlineData(ToolsRow.EmptyTools)]
    [InlineData(ToolsRow.SmallTools)]
    [InlineData(ToolsRow.PayloadSizeInputSchemaWithoutImage)]
    public void PwExtAnswer_AtTheValidatedSizeLimit_PassesThroughWithOneSendBufferAndNoSecondPayloadCopy(ToolsRow row)
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        var data = MaximumAnswer(row);
        var frames = Frames(id => rig.PwResult(id, data.DeepClone()).ToJsonString());
        var next = 0;

        var allocated = AllocationProbe.BytesPerOp(
            () =>
            {
                rig.Post(cli, RelayRig.PwRequest($"probe-{next}"));
                rig.PostBytes(extension, frames[next++]);
            },
            Iterations,
            Warmup
        );

        var delivered = rig.Sent(cli, "cli-pw-ext-result");
        Assert.Equal(Iterations + Warmup, delivered.Count);
        Assert.All(delivered, frame =>
        {
            Assert.True(frame.GetProperty("ok").GetBoolean());
            Assert.True(RelayRig.JsonEqual(frame.GetProperty("data"), data));
        });
        Assert.True(frames[0].Length > 700_000, $"the probe frame is only {frames[0].Length} bytes");
        Assert.True(allocated < frames[0].Length * BufferAllowance, $"{allocated} bytes per answer for a {frames[0].Length} byte frame");
    }

    public enum Escape
    {
        Slash,
        Plus,
        Letter,
        Mixed,
    }

    private static (string Encoded, string Decoded) EscapedImage(Escape kind)
    {
        const string prefix = "data:image/png;base64,";
        var encoded = new StringBuilder(PwExtFormat.MaxImageChars + 4000).Append(prefix);
        var decoded = new StringBuilder(PwExtFormat.MaxImageChars).Append(prefix);
        for (var i = prefix.Length; i < PwExtFormat.MaxImageChars; i++)
        {
            var (wire, text) = (kind, i) switch
            {
                (Escape.Slash or Escape.Mixed, _) when i % 1000 == 0 => ("\\/", "/"),
                (Escape.Plus or Escape.Mixed, 5000) => ("\\u002B", "+"),
                (Escape.Letter or Escape.Mixed, 7000) => ("\\u0041", "A"),
                _ => ("A", "A"),
            };
            encoded.Append(wire);
            decoded.Append(text);
        }
        return (encoded.ToString(), decoded.ToString());
    }

    [Theory]
    [InlineData(Escape.Slash)]
    [InlineData(Escape.Plus)]
    [InlineData(Escape.Letter)]
    [InlineData(Escape.Mixed)]
    public void PwExtAnswer_WithAnEscapedImageAtTheLimit_PassesThroughWithOneSendBufferAndNoSecondPayloadCopy(Escape kind)
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        var (encoded, decoded) = EscapedImage(kind);
        var text = new string('t', PwExtFormat.MaxTextChars);
        var frames = Frames(id => Encoding.UTF8.GetString(rig.PwImageAnswer(id, encoded, text)));
        var next = 0;

        var allocated = AllocationProbe.BytesPerOp(
            () =>
            {
                rig.Post(cli, RelayRig.PwRequest($"probe-{next}"));
                rig.PostBytes(extension, frames[next++]);
            },
            Iterations,
            Warmup
        );

        var delivered = rig.Sent(cli, "cli-pw-ext-result");
        Assert.Equal(Iterations + Warmup, delivered.Count);
        Assert.All(delivered, frame =>
        {
            Assert.True(frame.GetProperty("ok").GetBoolean());
            Assert.Equal(decoded, frame.GetProperty("data").GetProperty("image").GetString());
        });
        Assert.True(frames[0].Length > encoded.Length, "the escaped frame is not larger than the image");
        Assert.True(frames[0].Length <= ChatFormat.MaxPayloadBytes, $"the probe frame is {frames[0].Length} bytes");
        output.WriteLine($"{kind}: {allocated:F0} bytes per answer for a {frames[0].Length} byte frame, ratio {allocated / frames[0].Length:F3}");
        Assert.True(allocated < frames[0].Length * BufferAllowance, $"{allocated} bytes per answer for a {frames[0].Length} byte frame");
    }

    [Fact]
    public void ProtoAnswer_WithAPreviewAtTheLimit_PassesThroughWithOneSendBufferAndNoSecondPayloadCopy()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        var data = new JsonObject { ["kind"] = "verdict", ["verdict"] = RelayRig.ProtoVerdict(), ["previewDataUrl"] = Preview(ProtoFormat.PreviewMaxChars) };
        var frames = Frames(id => rig.ProtoResult(id, data.DeepClone()).ToJsonString());
        var next = 0;

        var allocated = AllocationProbe.BytesPerOp(
            () =>
            {
                rig.Post(cli, RelayRig.ProtoRequest($"probe-{next}"));
                rig.PostBytes(extension, frames[next++]);
            },
            Iterations,
            Warmup
        );

        var delivered = rig.Sent(cli, "cli-proto-result");
        Assert.Equal(Iterations + Warmup, delivered.Count);
        Assert.All(delivered, frame => Assert.True(frame.GetProperty("ok").GetBoolean()));
        Assert.True(allocated < frames[0].Length * BufferAllowance, $"{allocated} bytes per answer for a {frames[0].Length} byte frame");
    }
}
