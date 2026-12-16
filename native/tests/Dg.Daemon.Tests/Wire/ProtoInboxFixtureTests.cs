using System.Text;
using Dg.Core.Json;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Tests.Wire;

public sealed class ProtoInboxFixtureTests
{
    private static readonly string[] ProtoValidators =
    [
        "validateProtoCliRequest",
        "validateProtoMarkedUrl",
        "validateProtoBrowserData",
        "validateStyleGuide",
        "validateProtoNotReadyError",
        "validateVerdict",
        "PROTO_WIRE",
    ];

    private static readonly string[] InboxValidators =
    [
        "validateInboxProvider",
        "validateInboxProfileName",
        "validateInboxProfile",
        "validateInboxAuthCache",
        "validateInboxBrowserRequest",
        "validateInboxBrowserResponse",
        "validateInboxCliRequest",
        "INBOX_WIRE",
    ];

    private static readonly string[] ProtoNotPorted =
        ["validateProtoPlan", "validateProtoRenderLimits", "canonicalizeStyleGuide", "escapeHtml", "sanitizeVariationHtml", "assembleAnswerPage"];

    private static readonly Dictionary<string, string[]> FrameTypes = new()
    {
        ["proto-format/PROTO_WIRE"] = ["proto-browser-request", "proto-browser-result", "proto-browser-progress"],
        ["inbox-format/INBOX_WIRE"] = ["inbox-browser-request", "inbox-browser-result"],
    };

    private static readonly Dictionary<string, int> MinimumDistinctErrors = new()
    {
        ["proto-format/validateProtoCliRequest"] = 13,
        ["proto-format/validateProtoMarkedUrl"] = 4,
        ["proto-format/validateProtoBrowserData"] = 8,
        ["proto-format/validateStyleGuide"] = 25,
        ["proto-format/validateProtoNotReadyError"] = 6,
        ["proto-format/validateVerdict"] = 11,
        ["proto-format/PROTO_WIRE"] = 22,
        ["inbox-format/validateInboxProvider"] = 1,
        ["inbox-format/validateInboxProfileName"] = 2,
        ["inbox-format/validateInboxProfile"] = 18,
        ["inbox-format/validateInboxAuthCache"] = 1,
        ["inbox-format/validateInboxBrowserRequest"] = 20,
        ["inbox-format/validateInboxBrowserResponse"] = 33,
        ["inbox-format/validateInboxCliRequest"] = 12,
        ["inbox-format/INBOX_WIRE"] = 12,
    };

    private static readonly Dictionary<string, long> ExpectedConstants = new()
    {
        ["proto-format/PROTO_MAX_TIMEOUT_MS"] = ProtoFormat.MaxTimeoutMs,
        ["proto-format/PROTO_MARKER_URL_MAX_LENGTH"] = ProtoFormat.MarkerUrlMaxLength,
        ["proto-format/PROTO_MARKED_URL_MAX_LENGTH"] = ProtoFormat.MarkedUrlMaxLength,
        ["proto-format/PROTO_PREVIEW_MAX_CHARS"] = ProtoFormat.PreviewMaxChars,
        ["proto-format/STYLE_GUIDE_MAX_CONTROLS"] = ProtoFormat.StyleGuideMaxControls,
        ["inbox-format/INBOX_MAX_PAGE_SIZE"] = InboxFormat.MaxPageSize,
        ["inbox-format/INBOX_MAX_MESSAGE_IDS"] = InboxFormat.MaxMessageIds,
        ["inbox-format/INBOX_MAX_CACHE_BYTES"] = InboxFormat.MaxCacheBytes,
        ["inbox-format/INBOX_MAX_TIMEOUT_MS"] = InboxFormat.MaxTimeoutMs,
        ["inbox-format/INBOX_DEFAULT_TIMEOUT_MS"] = InboxFormat.DefaultTimeoutMs,
    };

    public static TheoryData<string> AreaNames { get; } = [.. ProtoInboxFixtures.Areas];

    public static TheoryData<string, string> ValidRows { get; } = ProtoInboxFixtures.Names(row => !row.ParseFails && row.Valid);

    public static TheoryData<string, string> InvalidRows { get; } = ProtoInboxFixtures.Names(row => !row.ParseFails && !row.Valid);

    public static TheoryData<string, string> ParseFailRows { get; } = ProtoInboxFixtures.Names(row => row.ParseFails);

    public static TheoryData<string, string> SecretRows { get; } = ProtoInboxFixtures.Names(row => row.Secrets.Count > 0);

    public static TheoryData<string, string> EveryRow { get; } = ProtoInboxFixtures.Names(_ => true);

    public static TheoryData<string> RequiredEdgeNames { get; } = [.. ProtoInboxFixtures.RequiredEdges];

    public static TheoryData<string, string> ValidatorKeys { get; } = Keys(
        [.. ProtoValidators.Select(name => ("proto-format", name)), .. InboxValidators.Select(name => ("inbox-format", name))]
    );

    public static TheoryData<string, string> NotPortedKeys { get; } = Keys([.. ProtoNotPorted.Select(name => ("proto-format", name))]);

    public static TheoryData<string, string> FrameKeys { get; } = FrameTypeKeys();

    private static TheoryData<string, string> Keys(IEnumerable<(string Module, string Export)> items)
    {
        var data = new TheoryData<string, string>();
        foreach (var (module, export) in items)
            data.Add(module, export);
        return data;
    }

    private static TheoryData<string, string> FrameTypeKeys()
    {
        var data = new TheoryData<string, string>();
        foreach (var (key, types) in FrameTypes)
        foreach (var type in types)
            data.Add(key, type);
        return data;
    }

    private static string AreaOf(string module) => module == "proto-format" ? "proto" : "inbox";

    private static IEnumerable<WireRow> RowsFor(string key) => ProtoInboxFixtures.All().Where(row => row.Exports.Contains(key));

    [Theory]
    [MemberData(nameof(AreaNames))]
    public void Fixtures_AreaDirectory_HoldsRowFilesAndAManifest(string area)
    {
        Assert.NotEmpty(ProtoInboxFixtures.Files(area));
        Assert.True(ProtoInboxFixtures.ManifestExists(area), $"wire/{area}/manifest.json is missing");
        Assert.NotEmpty(ProtoInboxFixtures.AreaRows(area));
    }

    [Fact]
    public void Fixtures_RowNames_AreUniqueWithinAFile()
    {
        foreach (var area in ProtoInboxFixtures.Areas)
        foreach (var file in ProtoInboxFixtures.Files(area))
        {
            var duplicates = ProtoInboxFixtures.Rows(area, file).GroupBy(row => row.Name).Where(group => group.Count() > 1).Select(group => group.Key);

            Assert.Empty(duplicates);
        }
    }

    [Theory]
    [MemberData(nameof(ValidRows))]
    public void Validate_ValidFixture_IsAcceptedWithTheBunResult(string file, string name)
    {
        var row = ProtoInboxFixtures.Row(file, name);

        var outcome = ProtoInboxWireRunner.Run(row);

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
        var row = ProtoInboxFixtures.Row(file, name);

        var outcome = ProtoInboxWireRunner.Run(row);

        Assert.False(outcome.Ok, $"{row}: accepted");
        Assert.Equal(row.Error, outcome.Error);
    }

    [Theory]
    [MemberData(nameof(ParseFailRows))]
    public void Parse_FixtureThatBunCannotParse_IsRejectedByJsJson(string file, string name)
    {
        var row = ProtoInboxFixtures.Row(file, name);

        Assert.False(JsJson.TryParse(Encoding.UTF8.GetBytes(row.InputText()), out _), $"{row}: parsed");
    }

    [Theory]
    [MemberData(nameof(EveryRow))]
    public void Validate_AnyFixtureInputIncludingUnparseableBytes_ReturnsAResultAndNeverThrows(string file, string name)
    {
        var row = ProtoInboxFixtures.Row(file, name);

        var exception = Record.Exception(() => ProtoInboxWireRunner.Run(row));

        Assert.Null(exception);
    }

    [Theory]
    [MemberData(nameof(SecretRows))]
    public void Validate_RowWithSecrets_PutsNoSecretIntoTheErrorText(string file, string name)
    {
        var row = ProtoInboxFixtures.Row(file, name);

        var outcome = ProtoInboxWireRunner.Run(row);

        Assert.NotEmpty(row.Secrets);
        foreach (var secret in row.Secrets)
        {
            Assert.DoesNotContain(secret, outcome.Error ?? string.Empty, StringComparison.Ordinal);
            Assert.DoesNotContain(secret, row.Error ?? string.Empty, StringComparison.Ordinal);
        }
    }

    [Fact]
    public void Fixtures_AuthCacheRowWithAStringValue_DeclaresTheValueAsASecret()
    {
        var rows = RowsFor("inbox-format/validateInboxAuthCache")
            .Where(row => !row.ParseFails && row.Parsed() is { Kind: JsKind.String } text && text.AsString().Length > 0)
            .ToList();

        Assert.NotEmpty(rows);
        Assert.All(rows, row => Assert.NotEmpty(row.Secrets));
    }

    [Theory]
    [MemberData(nameof(RequiredEdgeNames))]
    public void Fixtures_RequiredEdgeTag_IsCarriedByAtLeastOneRow(string edge)
    {
        var tags = ProtoInboxFixtures.All().SelectMany(ProtoInboxFixtures.Edges).ToHashSet(StringComparer.Ordinal);

        Assert.Contains(edge, tags);
    }

    [Theory]
    [MemberData(nameof(AreaNames))]
    public void Manifest_EveryExportOfTheModule_HasAKnownMarkWithItsReasonOrValue(string area)
    {
        var module = area == "proto" ? "proto-format" : "inbox-format";

        var exports = ProtoInboxFixtures.Manifest(area).At("modules").At(module).Properties;

        Assert.NotEmpty(exports);
        foreach (var export in exports)
        {
            var mark = export.Value.Text("mark");
            Assert.Matches(@"^(validator|constant|not-ported|owned-by-slice-\d+)$", mark);
            if (mark is "not-ported" || mark.StartsWith("owned-by-slice-", StringComparison.Ordinal))
                Assert.False(string.IsNullOrWhiteSpace(export.Value.TextOrNull("reason")), $"{module}/{export.Key} has no reason");
            if (mark == "constant")
                Assert.True(export.Value.TryGetProperty("value", out _), $"{module}/{export.Key} has no value");
        }
    }

    [Theory]
    [MemberData(nameof(ValidatorKeys))]
    public void Manifest_PortedValidatorExport_IsMarkedValidator(string module, string export)
    {
        var mark = ProtoInboxFixtures.Manifest(AreaOf(module)).At("modules").At(module).At(export);

        Assert.Equal("validator", mark.Text("mark"));
    }

    [Theory]
    [MemberData(nameof(NotPortedKeys))]
    public void Manifest_ExportOfTheBunCliOnly_IsMarkedNotPortedWithAReason(string module, string export)
    {
        var mark = ProtoInboxFixtures.Manifest(AreaOf(module)).At("modules").At(module).At(export);

        Assert.Equal("not-ported", mark.Text("mark"));
        Assert.False(string.IsNullOrWhiteSpace(mark.TextOrNull("reason")));
    }

    [Fact]
    public void Manifest_ConstantMarks_AreExactlyTheConstantsOfTheNativeModulesWithTheirValues()
    {
        var marked = new Dictionary<string, JsValue>();
        foreach (var (area, module) in new[] { ("proto", "proto-format"), ("inbox", "inbox-format") })
        foreach (var export in ProtoInboxFixtures.Manifest(area).At("modules").At(module).Properties.Where(item => item.Value.Text("mark") == "constant"))
            marked[$"{module}/{export.Key}"] = export.Value.At("value");

        var scalars = marked.Where(item => item.Value.Kind == JsKind.Number).ToList();

        Assert.Equal(ExpectedConstants.Keys.Order(StringComparer.Ordinal), scalars.Select(item => item.Key).Order(StringComparer.Ordinal));
        foreach (var (key, value) in scalars)
            Assert.Equal(ExpectedConstants[key], (long)value.AsNumber());
        var timeouts = marked["proto-format/PROTO_DEFAULT_TIMEOUT_MS"];
        Assert.Equal(ProtoFormat.DefaultScrapeTimeoutMs, timeouts.Long("scrape"));
        Assert.Equal(ProtoFormat.DefaultPlantTimeoutMs, timeouts.Long("plant"));
    }

    [Theory]
    [MemberData(nameof(ValidatorKeys))]
    public void Fixtures_PortedValidatorExport_HasAValidAndAnInvalidRow(string module, string export)
    {
        var rows = RowsFor($"{module}/{export}").ToList();

        Assert.Contains(rows, row => row.Valid);
        Assert.Contains(rows, row => !row.Valid && !row.ParseFails);
    }

    [Fact]
    public void Fixtures_ResultBearingExports_CarryTheResultInEveryValidRow()
    {
        string[] keys =
        [
            "proto-format/markedUrlForTimeout",
            "proto-format/validateProtoMarkedUrl",
            "proto-format/PROTO_WIRE",
            "inbox-format/validateInboxProvider",
            "inbox-format/validateInboxProfileName",
            "inbox-format/INBOX_WIRE",
        ];

        foreach (var key in keys)
        {
            var rows = RowsFor(key).Where(row => row.Valid && !row.ParseFails).ToList();

            Assert.NotEmpty(rows);
            Assert.All(rows, row => Assert.NotNull(row.Result));
        }
    }

    [Fact]
    public void Fixtures_MarkedUrlForTimeout_HasRowsThatGiveABunString()
    {
        var rows = RowsFor("proto-format/markedUrlForTimeout").ToList();

        Assert.NotEmpty(rows);
        Assert.All(rows, row => Assert.Equal(JsKind.String, row.Result!.Kind));
    }

    [Theory]
    [MemberData(nameof(ValidatorKeys))]
    public void Fixtures_PortedValidatorExport_HasATwoErrorsInputThatFailsOnTheFirstCheck(string module, string export)
    {
        var key = $"{module}/{export}";
        var rows = RowsFor(key).Where(row => ProtoInboxFixtures.Edges(row).Contains(ProtoInboxFixtures.TwoErrorsEdge)).ToList();

        Assert.NotEmpty(rows);
        Assert.All(rows, row => Assert.False(row.Valid));
        if (FrameTypes.TryGetValue(key, out var types))
            Assert.All(types, type => Assert.Contains(rows, row => row.Type == type));
    }

    [Theory]
    [MemberData(nameof(FrameKeys))]
    public void Fixtures_WireFrameType_HasAValidAndAnInvalidRow(string key, string type)
    {
        var rows = RowsFor(key).Where(row => row.Type == type).ToList();

        Assert.Contains(rows, row => row.Valid);
        Assert.Contains(rows, row => !row.Valid);
    }

    [Fact]
    public void Fixtures_InvalidRowsOfEachValidator_CoverEnoughDistinctErrorBranches()
    {
        foreach (var (key, minimum) in MinimumDistinctErrors)
        {
            var errors = RowsFor(key).Where(row => !row.Valid && !row.ParseFails).Select(row => row.Error).Distinct(StringComparer.Ordinal).ToList();

            Assert.True(errors.Count >= minimum, $"{key}: {errors.Count} distinct errors, at least {minimum} expected");
            Assert.All(errors, Assert.NotNull);
        }
    }

    [Fact]
    public void Fixtures_UrlEdgeRows_GiveTheBunStringOrErrorForMarkedUrlForTimeoutAndValidateProtoMarkedUrl()
    {
        var urlEdges = ProtoInboxFixtures.RequiredEdges.Where(edge => edge.StartsWith("url-", StringComparison.Ordinal)).ToList();

        foreach (var edge in urlEdges)
        {
            var rows = ProtoInboxFixtures.All().Where(row => ProtoInboxFixtures.Edges(row).Contains(edge)).ToList();

            Assert.Contains(rows, row => row.Exports.Contains("proto-format/markedUrlForTimeout"));
            Assert.Contains(rows, row => row.Exports.Contains("proto-format/validateProtoMarkedUrl"));
        }
    }
}
