using Dg.Core.Json;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Tests.Wire;

public sealed class PwExtFixtureTests
{
    private static readonly string[] PayloadKeys = ["value", "body", "headers", "args", "text"];

    public static TheoryData<string> PwExtFileNames { get; } = [.. PwExtFixtures.PwExtFiles];

    public static TheoryData<string, string> ValidRows { get; } = PwExtFixtures.Names("pw-ext", PwExtFixtures.PwExtFiles, row => row.Valid);

    public static TheoryData<string, string> InvalidRows { get; } = PwExtFixtures.Names("pw-ext", PwExtFixtures.PwExtFiles, row => !row.Valid);

    public static TheoryData<string, string> SecretRows { get; } =
        PwExtFixtures.Names("pw-ext", PwExtFixtures.PwExtFiles, row => row.Secrets.Count > 0);

    [Theory]
    [MemberData(nameof(PwExtFileNames))]
    public void Fixtures_PwExtFile_HoldsRowsOfUniqueNames(string file)
    {
        var rows = PwExtFixtures.Rows("pw-ext", file);

        Assert.NotEmpty(rows);
        Assert.Equal(rows.Count, rows.Select(row => row.Name).Distinct(StringComparer.Ordinal).Count());
    }

    [Fact]
    public void Fixtures_RelayAndPwExtRows_CarryEveryRequiredEdgeTag()
    {
        var tags = PwExtFixtures.AllPwExt().Concat(PwExtFixtures.AllRelay()).SelectMany(PwExtFixtures.Edges).ToHashSet(StringComparer.Ordinal);

        foreach (var edge in PwExtFixtures.RequiredEdges)
            Assert.Contains(edge, tags);
    }

    [Theory]
    [MemberData(nameof(ValidRows))]
    public void Validate_ValidFixture_IsAcceptedWithTheBunResult(string file, string name)
    {
        var row = PwExtFixtures.Row("pw-ext", file, name);

        var outcome = PwExtWireRunner.Run(row);

        Assert.True(outcome.Ok, $"{row}: rejected with {outcome.Error}");
        Assert.Null(outcome.Error);
        if (row.Result is { } expected)
        {
            Assert.NotNull(outcome.Result);
            Assert.True(
                WireFixtures.Same(expected, outcome.Result),
                $"{row}: expected {WireFixtures.Text(expected)}, got {WireFixtures.Text(outcome.Result)}"
            );
        }
    }

    [Theory]
    [MemberData(nameof(InvalidRows))]
    public void Validate_InvalidFixture_ReturnsTheBunErrorTextCharacterForCharacter(string file, string name)
    {
        var row = PwExtFixtures.Row("pw-ext", file, name);

        var outcome = PwExtWireRunner.Run(row);

        Assert.False(outcome.Ok, $"{row}: accepted");
        Assert.Equal(row.Error, outcome.Error);
        if (row.Result is { } expected)
        {
            Assert.NotNull(outcome.Result);
            Assert.True(WireFixtures.Same(expected, outcome.Result), $"{row}: result differs");
        }
    }

    [Theory]
    [MemberData(nameof(SecretRows))]
    public void Validate_RowWithSecrets_PutsNoSecretIntoTheErrorTextOrTheResultText(string file, string name)
    {
        var row = PwExtFixtures.Row("pw-ext", file, name);

        var outcome = PwExtWireRunner.Run(row);

        foreach (var secret in row.Secrets)
        {
            Assert.DoesNotContain(secret, outcome.Error ?? string.Empty, StringComparison.Ordinal);
            Assert.DoesNotContain(secret, row.Error ?? string.Empty, StringComparison.Ordinal);
        }
    }

    [Fact]
    public void Fixtures_InvalidRowWithAPayloadField_DeclaresItsSecrets()
    {
        var withPayload = PwExtFixtures
            .AllPwExt()
            .Concat(PwExtFixtures.AllRelay())
            .Where(row => !row.Valid && !row.ParseFails && row.Parsed() is { } parsed && CarriesPayload(parsed))
            .ToList();

        Assert.NotEmpty(withPayload);
        Assert.All(withPayload, row => Assert.NotEmpty(row.Secrets));
    }

    [Fact]
    public void Fixtures_CallRowWithArgs_DeclaresItsSecretsWhetherValidOrNot()
    {
        var withArgs = PwExtFixtures.Rows("pw-ext", "requests").Where(row => ArgsOf(row) is not null).ToList();

        Assert.Contains(withArgs, row => row.Valid);
        Assert.Contains(withArgs, row => !row.Valid);
        Assert.All(withArgs, row => Assert.NotEmpty(row.Secrets));
    }

    [Theory]
    [InlineData("call")]
    [InlineData("webmcp-call")]
    public void Fixtures_CallArgsLimitRows_CoverTheLimitOneOverAndTheRowsThatShrinkUnderIt(string verb)
    {
        var rows = PwExtFixtures.Rows("pw-ext", "requests").Where(row => VerbOf(row) == verb && row.Name.Contains("-args-", StringComparison.Ordinal)).ToList();

        Assert.Contains(rows, row => row.Valid && PwExtFixtures.Edges(row).Contains("byte-limit-at"));
        Assert.Contains(rows, row => !row.Valid && PwExtFixtures.Edges(row).Contains("byte-limit-one-over"));
        Assert.Contains(rows, row => row.Valid && row.Name.EndsWith("duplicate-key-shrinks-under-limit", StringComparison.Ordinal));
        Assert.Contains(rows, row => row.Valid && row.Name.EndsWith("white-space-shrinks-under-limit", StringComparison.Ordinal));
        Assert.All(rows.Where(row => row.Valid && row.Name.EndsWith("shrinks-under-limit", StringComparison.Ordinal)), row => Assert.True(row.InputText().Length > PwExtFormat.MaxCallArgsBytes));
    }

    [Fact]
    public void ValidateRequest_ArgsOverTheLimit_LogsTheLimitTextAndNoPartOfTheArguments()
    {
        var rows = PwExtFixtures
            .Rows("pw-ext", "requests")
            .Where(row => !row.Valid && row.Error is { } error && error.Contains("args exceeds", StringComparison.Ordinal))
            .ToList();

        Assert.NotEmpty(rows);
        foreach (var row in rows)
        {
            var error = PwExtWireRunner.Run(row).Error!;
            var args = ArgsOf(row)!;

            Assert.Equal($"pw-ext request.args exceeds {PwExtFormat.MaxCallArgsBytes} bytes", error);
            Assert.Equal(row.Error, error);
            Assert.NotEmpty(row.Secrets);
            foreach (var text in StringsOf(args).Where(text => text.Length > 0))
                Assert.DoesNotContain(text, error, StringComparison.Ordinal);
        }
    }

    [Fact]
    public void Verbs_EachVerbOfTheEmbeddedFile_HasAValidRowAnInvalidRowAndOneStepRow()
    {
        var tables = PwExtVerbs.Load().Value;
        var requests = PwExtFixtures.Rows("pw-ext", "requests");
        var steps = PwExtFixtures.Rows("pw-ext", "steps");

        foreach (var module in PwExtFixtures.PwExtModules)
        {
            foreach (var verb in tables.Verbs(module))
            {
                Assert.Contains(requests, row => row.Valid && VerbOf(row) == verb);
                Assert.Contains(requests, row => !row.Valid && VerbOf(row) == verb);
                Assert.Single(steps, row => VerbOf(row) == verb);
            }
        }
    }

    [Fact]
    public void Verbs_EachVerbOfTheEmbeddedFile_HasACheckThatRaisesSomethingOtherThanAnUnsupportedVerb()
    {
        var tables = PwExtVerbs.Load().Value;

        foreach (var module in PwExtFixtures.PwExtModules)
        {
            foreach (var verb in tables.Verbs(module))
            {
                var result = PwExtFormat.ValidateRequest(System.Text.Encoding.UTF8.GetBytes($$"""{"verb":"{{verb}}","unknownProbeField":1}"""));

                Assert.False(result.IsOk, verb);
                Assert.DoesNotMatch(@"not a supported verb|not an? \w+ verb", result.Error!);
            }
        }
    }

    [Fact]
    public void ValidateCliRequest_ValidFrame_KeepsTheRequestAsTheBytesOfItsRange()
    {
        var frame = """{"type":"cli-pw-ext-request","requestId":"req-1","request":{"verb":"snapshot"},"timeoutMs":30000,"protocolVersion":1}"""u8;

        var result = PwExtFormat.ValidateCliRequest(frame);

        Assert.True(result.IsOk, result.Error);
        Assert.Equal("""{"verb":"snapshot"}"""u8.ToArray(), frame[result.Value].ToArray());
    }

    [Theory]
    [InlineData("""{"type":"cli-pw-ext-request","requestId":"req-1","request":{"verb":"fill","target":"#a","value":"hunter2-secret-value"},"timeoutMs":0,"protocolVersion":1}""", "hunter2-secret-value")]
    [InlineData("""{"type":"cli-pw-ext-request","requestId":"req-1","request":{"verb":"fetch","path":"/x","body":"body-secret-7731","headers":{"authorization":"Bearer headers-secret-9"}},"timeoutMs":0,"protocolVersion":1}""", "body-secret-7731")]
    [InlineData("""{"type":"cli-pw-ext-request","requestId":"req-1","request":{"verb":"call","name":"t","args":{"k":"args-secret-4412"},"zzz":1},"timeoutMs":30000,"protocolVersion":1}""", "args-secret-4412")]
    [InlineData("""{"type":"cli-pw-ext-request","requestId":"req-1","request":{"verb":"type","text":"text-secret-5520","unknown":true},"timeoutMs":30000,"protocolVersion":1}""", "text-secret-5520")]
    public void ValidateCliRequest_RejectedRequest_PutsNoPayloadValueIntoTheErrorText(string frame, string secret)
    {
        var result = PwExtFormat.ValidateCliRequest(System.Text.Encoding.UTF8.GetBytes(frame));

        Assert.False(result.IsOk);
        Assert.DoesNotContain(secret, result.Error!, StringComparison.Ordinal);
        Assert.DoesNotContain(secret, result.ToString(), StringComparison.Ordinal);
    }

    [Theory]
    [InlineData(null, false)]
    [InlineData("", false)]
    [InlineData("9.12.0", true)]
    [InlineData("9.12.1", true)]
    [InlineData("10.0.0", true)]
    [InlineData("9.11.9", false)]
    [InlineData("8.99.99", false)]
    [InlineData("9.12", false)]
    [InlineData("9.12.0+abc", true)]
    [InlineData("9.12.0-beta", true)]
    [InlineData("09.12.0", true)]
    [InlineData("v9.12.0", false)]
    [InlineData("9.12.0\n", false)]
    [InlineData("9.12.0 ", false)]
    [InlineData("9.12.0.1", false)]
    [InlineData("٩.12.0", false)]
    public void VersionAtLeast_VersionText_GivesTheBunVerdictForTheStepFloor(string? version, bool expected)
    {
        Assert.Equal(expected, RelayFeatures.VersionAtLeast(version, PwExtFormat.StepExtensionVersion));
    }

    [Fact]
    public void RelayWire_PwExtBrowserFrames_AreRelayTypesAndOnlyTheResultIsInbound()
    {
        Assert.True(RelayWire.IsRelayType("pw-ext-browser-request"));
        Assert.True(RelayWire.IsRelayType("pw-ext-browser-result"));
        Assert.True(RelayWire.IsRelayType("pw-ext-browser-cancel"));
        Assert.False(RelayWire.IsRelayType("cli-pw-ext-request"));
        Assert.True(RelayWire.IsInbound("pw-ext-browser-result"));
        Assert.False(RelayWire.IsInbound("pw-ext-browser-request"));
        Assert.False(RelayWire.IsInbound("pw-ext-browser-cancel"));
    }

    [Fact]
    public void RelayFeatures_PwExt_DefaultsTheTimeoutToTheFormatDefaultAndNamesEverySixFrames()
    {
        var feature = RelayFeatures.PwExt;

        Assert.Equal(PwExtFormat.DefaultTimeoutMs, feature.DefaultTimeoutMs);
        Assert.Equal(["browserCancel", "browserRequest", "browserResult", "cliCancel", "cliRequest", "cliResult"], feature.Frames.Keys.Order(StringComparer.Ordinal));
        Assert.Equal(feature.Frames.Count, feature.Frames.Values.Distinct(StringComparer.Ordinal).Count());
        Assert.Equal([feature.Frames["browserResult"]], feature.Inbound);
    }

    [Fact]
    public void VersionAtLeast_NullFloor_Throws()
    {
        Assert.Throws<ArgumentNullException>(() => RelayFeatures.VersionAtLeast("9.12.0", null!));
    }

    [Fact]
    public void ParseKeyChord_ModifierList_NamesTheFiveModifiersOfBun()
    {
        Assert.Equal(["Shift", "Control", "Alt", "Meta", "ControlOrMeta"], KeyboardKeys.Modifiers);
    }

    private static JsValue? ArgsOf(WireRow row) =>
        row.Parsed() is { Kind: JsKind.Object } parsed && parsed.TryGetProperty("args", out var args) ? args : null;

    private static IEnumerable<string> StringsOf(JsValue value) =>
        value.Kind switch
        {
            JsKind.String => [value.AsString()],
            JsKind.Object => value.Properties.SelectMany(property => StringsOf(property.Value)),
            JsKind.Array => value.Items.SelectMany(StringsOf),
            _ => [],
        };

    private static string? VerbOf(WireRow row) =>
        row.Parsed() is { Kind: JsKind.Object } parsed && parsed.TryGetProperty("verb", out var verb) && verb is { Kind: JsKind.String }
            ? verb.AsString()
            : null;

    private static bool CarriesPayload(JsValue value) =>
        value.Kind switch
        {
            JsKind.Object => value.Properties.Any(property => PayloadKeys.Contains(property.Key) || CarriesPayload(property.Value)),
            JsKind.Array => value.Items.Any(CarriesPayload),
            _ => false,
        };
}
