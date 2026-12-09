using System.Text.Json;
using Dg.Phone.Files;
using Dg.Phone.Receive;

namespace Dg.Phone.Tests.Files;

public sealed class ImageCodecTests
{
    private const string OpenFile = "files/image-open.json";
    private const string SniffFile = "files/image-sniff.json";

    public static TheoryData<string> OpenRows => PhoneFixtures.RowNames(OpenFile, "rows");

    public static TheoryData<string> SniffRows => PhoneFixtures.RowNames(SniffFile, "rows");

    [Theory]
    [MemberData(nameof(OpenRows))]
    public void Open_FixtureCipher_GivesTheBunResult(string name)
    {
        var row = PhoneFixtures.Row(OpenFile, "rows", name);
        var offer = row.GetProperty("offer");
        var expect = row.GetProperty("expect");

        var opened = ImageCodec.Open(
            row.Bytes("cipher"),
            new ImageOffer(
                offer.Text("x"),
                offer.Text("ox"),
                offer.GetProperty("size").GetInt64(),
                offer.Text("key"),
                offer.Text("nonce")
            )
        );

        Assert.Equal(expect.GetProperty("ok").GetBoolean(), opened.Ok);
        if (opened.Ok)
        {
            Assert.Equal(expect.Text("type"), opened.Type);
            Assert.Equal(expect.Bytes("plain"), opened.Plain);
        }
        else
            Assert.Equal(expect.Text("reason"), opened.Failure);
    }

    [Theory]
    [MemberData(nameof(SniffRows))]
    public void SniffAndPixels_FixtureBytes_AgreeWithBun(string name)
    {
        var row = PhoneFixtures.Row(SniffFile, "rows", name);
        var bytes = row.Bytes("bytes");

        var type = ImageCodec.Sniff(bytes);

        Assert.Equal(Nullable(row, "type"), type);
        var pixels = type is null ? null : ImageCodec.Pixels(bytes, type);
        Assert.Equal(row.GetProperty("pixels").ValueKind == JsonValueKind.Null ? null : row.GetProperty("pixels").GetDouble(), pixels);
    }

    [Fact]
    public void Open_PixelCapFixture_ReportsTheCapTheBunCodeUses()
    {
        using var document = PhoneFixtures.Load(OpenFile);

        Assert.Equal(ImageCodec.MaxImagePixels, document.RootElement.GetProperty("maxImagePixels").GetDouble());
    }

    [Theory]
    [InlineData("image/png", "png")]
    [InlineData("image/jpeg", "jpg")]
    [InlineData("image/webp", "webp")]
    public void FileName_KnownType_UsesTheExtensionTable(string type, string extension)
    {
        var sha = new string('a', 64);

        Assert.Equal($"{sha}.{extension}", ImageCodec.FileName(sha, type));
    }

    [Theory]
    [InlineData("image/gif", "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")]
    [InlineData("image/png", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA")]
    [InlineData("image/png", "../etc/passwd")]
    public void FileName_UnknownTypeOrBadHash_IsNull(string type, string sha)
    {
        Assert.Null(ImageCodec.FileName(sha, type));
    }

    private static string? Nullable(JsonElement row, string property) =>
        row.GetProperty(property).ValueKind == JsonValueKind.Null ? null : row.Text(property);
}
