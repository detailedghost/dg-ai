using System.Text.Json.Nodes;
using Dg.Core.Json;
using Dg.Daemon.Tests.Rig;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Tests.Wire;

public sealed class PwExtVerbsTests
{
    private const string Resource = "pw-ext-verbs.json";

    private static byte[] File() => System.IO.File.ReadAllBytes(RepoPaths.Combine("pkg", "common", "data", Resource));

    private static byte[] Changed(Action<JsonNode> change)
    {
        var node = JsonNode.Parse(File())!;
        change(node);
        return System.Text.Encoding.UTF8.GetBytes(node.ToJsonString());
    }

    [Fact]
    public void Embedded_Resource_HoldsTheBytesOfTheFile()
    {
        Assert.Contains(Resource, typeof(PwExtVerbs).Assembly.GetManifestResourceNames());

        Assert.Equal(File(), PwExtVerbs.EmbeddedBytes());
    }

    [Theory]
    [InlineData("")]
    [InlineData("{")]
    [InlineData("[]")]
    [InlineData("{\"input\":{}}")]
    [InlineData("{\"input\":{\"verbs\":\"check\",\"allowedKeys\":{},\"constants\":{}}}")]
    public void Parse_MalformedOrIncompleteBytes_FailsWithAnErrorThatNamesTheResource(string text)
    {
        var result = PwExtVerbs.Parse(System.Text.Encoding.UTF8.GetBytes(text));

        Assert.False(result.IsOk);
        Assert.Contains(Resource, result.Error, StringComparison.Ordinal);
    }

    [Fact]
    public void Parse_TheFile_GivesTheVerbSetsOfTheJsonForEachModule()
    {
        var data = JsJson.Parse(File());

        var tables = PwExtVerbs.Parse(File());

        Assert.True(tables.IsOk, tables.Error);
        foreach (var module in PwExtFixtures.PwExtModules)
            Assert.Equal(data.At(module).List("verbs").Select(verb => verb.AsString()), tables.Value.Verbs(module));
    }

    [Fact]
    public void Parse_TheFile_GivesTheConstantsOfTheJson()
    {
        var tables = PwExtVerbs.Parse(File()).Value;

        Assert.Equal(16_384, tables.Constant("page", "EVAL_MAX_BYTES"));
        Assert.Equal(200, tables.Constant("page", "RESIZE_MIN"));
        Assert.Equal(10_000, tables.Constant("page", "RESIZE_MAX"));
        Assert.Equal(100_000, tables.Constant("pointer", "POINTER_MAX_COORD"));
        Assert.Equal(["left", "middle", "right"], tables.Buttons());
    }

    [Fact]
    public void ValidateRequest_AllowedKeyAddedInTheJson_AcceptsTheKeyWhereTheEmbeddedFileRefusesIt()
    {
        var request = """{"verb":"reload","extra":1}"""u8.ToArray();
        var changed = PwExtVerbs.Parse(Changed(root => root["navigation"]!["allowedKeys"]!["reload"]!.AsArray().Add((JsonNode?)JsonValue.Create("extra"))));

        Assert.True(changed.IsOk, changed.Error);
        Assert.True(PwExtFormat.ValidateRequest(request, changed.Value).IsOk);
        var embedded = PwExtFormat.ValidateRequest(request);
        Assert.False(embedded.IsOk);
        Assert.Equal("pw-ext navigation request has unknown field \"extra\"", embedded.Error);
    }

    [Fact]
    public void ValidateRequest_ConstantChangedInTheJson_ChangesTheLimitOfTheValidator()
    {
        var request = """{"verb":"resize","width":400,"height":400}"""u8.ToArray();
        var changed = PwExtVerbs.Parse(Changed(root => root["page"]!["constants"]!["RESIZE_MAX"] = 300));

        var result = PwExtFormat.ValidateRequest(request, changed.Value);

        Assert.False(result.IsOk);
        Assert.Equal("pw-ext page request.width must be a whole number between 200 and 300", result.Error);
        Assert.True(PwExtFormat.ValidateRequest(request).IsOk);
    }

    [Fact]
    public void ValidateRequest_VerbRemovedFromTheJson_IsNotAVerbOfTheModule()
    {
        var request = """{"verb":"reload"}"""u8.ToArray();
        var changed = PwExtVerbs.Parse(
            Changed(root =>
            {
                root["navigation"]!["verbs"] = new JsonArray("go-back", "go-forward");
                root["navigation"]!["allowedKeys"]!.AsObject().Remove("reload");
            })
        );

        Assert.False(PwExtFormat.ValidateRequest(request, changed.Value).IsOk);
    }

    [Fact]
    public void Parse_VerbWithoutAnAllowedKeyList_FailsWithAnErrorThatNamesTheResource()
    {
        var result = PwExtVerbs.Parse(Changed(root => root["input"]!["allowedKeys"]!.AsObject().Remove("type")));

        Assert.False(result.IsOk);
        Assert.Contains(Resource, result.Error, StringComparison.Ordinal);
        Assert.Contains("type", result.Error, StringComparison.Ordinal);
    }

    public static TheoryData<string> NullMembers() =>
        [
            "navigation",
            "page.constants.EVAL_MAX_BYTES",
            "pointer.constants.POINTER_BUTTONS",
            "pointer.constants.POINTER_BUTTONS.0",
            "input.verbs",
            "input.allowedKeys",
            "input.constants",
            "input.verbs.0",
            "input.allowedKeys.type",
            "input.allowedKeys.type.0",
        ];

    [Theory]
    [MemberData(nameof(NullMembers))]
    public void Parse_NullMember_FailsWithAnErrorThatNamesTheResource(string path)
    {
        var bytes = Changed(root =>
        {
            var steps = path.Split('.');
            var parent = root;
            foreach (var step in steps[..^1])
                parent = int.TryParse(step, out var index) ? parent[index]! : parent[step]!;
            if (int.TryParse(steps[^1], out var at))
                parent[at] = null;
            else
                parent[steps[^1]] = null;
        });

        var result = PwExtVerbs.Parse(bytes);

        Assert.False(result.IsOk);
        Assert.Contains(Resource, result.Error, StringComparison.Ordinal);
        Assert.Contains(path.Split('.')[0], result.Error, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("""{"navigation":null}""", "navigation")]
    [InlineData("null", "is not an object")]
    [InlineData("[]", "is not valid")]
    [InlineData("1", "is not valid")]
    [InlineData("\"text\"", "is not valid")]
    public void Parse_TopLevelJsonThatIsNotTheModuleTable_FailsWithoutThrowing(string text, string part)
    {
        var bytes = System.Text.Encoding.UTF8.GetBytes(text);
        WireResult<PwExtVerbTables> result = default;

        var exception = Record.Exception(() => result = PwExtVerbs.Parse(bytes));

        Assert.Null(exception);
        Assert.False(result.IsOk);
        Assert.Contains(Resource, result.Error, StringComparison.Ordinal);
        Assert.Contains(part, result.Error, StringComparison.Ordinal);
    }

    [Fact]
    public void Parse_SameBadBytesTwice_GiveTheSameFail()
    {
        var bytes = Changed(root => root["page"]!["constants"]!["EVAL_MAX_BYTES"] = null);

        var first = PwExtVerbs.Parse(bytes);
        var second = PwExtVerbs.Parse(bytes);

        Assert.False(first.IsOk);
        Assert.Equal(first, second);
    }

    [Fact]
    public void Load_CalledTwice_GivesTheSameTables()
    {
        var first = PwExtVerbs.Load();
        var second = PwExtVerbs.Load();

        Assert.True(first.IsOk, first.Error);
        Assert.Same(first.Value, second.Value);
    }
}
