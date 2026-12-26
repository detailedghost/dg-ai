using System.Text.RegularExpressions;
using Dg.Core.Json;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Tests.Wire;

public sealed partial class WireManifestTests
{
    public static readonly (string Module, string Export)[] ExpectedValidators =
    [
        ("assert", "requireString"),
        ("assert", "requireRecord"),
        ("assert", "requireFiniteNumber"),
        ("assert", "requireOneOf"),
        ("assert", "requireStringArray"),
        ("assert", "requireStringRecord"),
        ("chat-format", "createChatFrameValidator"),
        ("chat-format", "validateIsoTimestamp"),
        ("chat-format", "validateOverwatchLane"),
        ("chat-format", "validateOverwatchLaneUpdate"),
        ("chat-format", "validateOverwatchMerge"),
        ("chat-format", "validateOverwatchAction"),
        ("chat-format", "validateCommandManifest"),
        ("chat-format", "validateSessionBootstrap"),
        ("chat-format", "validateSessionAdopt"),
        ("chat-format", "validateLinkFrame"),
        ("chat-format", "isLinkFrame"),
        ("chat-frame", "validateChatFrame"),
        ("session-connect", "validateAttachRequest"),
        ("session-connect", "decideLocalAttach"),
        ("pw-ext-credential-format", "PW_EXT_CREDENTIAL_NAME"),
        ("pw-ext-credential-format", "PW_EXT_CREDENTIAL_SITE"),
        ("pw-ext-credential-format", "pwExtCredentialName"),
        ("pw-ext-credential-format", "validatePwExtCredentialStore"),
        ("pw-ext-credential-format", "validatePwExtCredentialStored"),
        ("pw-ext-credential-format", "parsePwExtCredentialRef"),
        ("pw-ext-credential-format", "validatePwExtCredentialRead"),
        ("pw-ext-credential-format", "validatePwExtCredentialValue"),
        ("credentials-format", "CREDENTIAL_NAME_PATTERN"),
        ("credentials-format", "CREDENTIAL_GRANT_PREFIX_PATTERN"),
        ("credentials-format", "APPROVAL_MAC"),
        ("credentials-format", "APPROVAL_KEY"),
        ("credentials-format", "isInjectionEnvName"),
        ("credentials-format", "isReservedCredentialPrefix"),
        ("credentials-format", "credentialNameInPrefix"),
        ("credentials-format", "fillSitesOf"),
        ("credentials-format", "validateCredentialName"),
        ("credentials-format", "validateCredentialGrantPrefix"),
        ("credentials-format", "validateCredentialMeta"),
        ("credentials-format", "validateCredentialValue"),
        ("credentials-format", "validateCredentialsCliRequest"),
    ];

    public static readonly (string Module, string Export)[] BorrowedValidators = [("proto-format", "validateProtoIdentifier")];

    private static readonly string[] CredentialPredicates =
    [
        "credentials-format/CREDENTIAL_NAME_PATTERN",
        "credentials-format/CREDENTIAL_GRANT_PREFIX_PATTERN",
        "credentials-format/APPROVAL_MAC",
        "credentials-format/APPROVAL_KEY",
        "credentials-format/isInjectionEnvName",
        "credentials-format/isReservedCredentialPrefix",
        "credentials-format/credentialNameInPrefix",
        "credentials-format/fillSitesOf",
    ];

    private static readonly string[] NonScalarConstants =
        ["PW_EXT_CREDENTIAL_SOURCES", "RESERVED_CREDENTIAL_PREFIXES", "APPROVAL_FIELD_COUNTS"];

    private static readonly HashSet<string> ExportsWithoutErrorText =
    [
        "chat-format/isLinkFrame",
        "session-connect/decideLocalAttach",
        "pw-ext-credential-format/PW_EXT_CREDENTIAL_NAME",
        "pw-ext-credential-format/PW_EXT_CREDENTIAL_SITE",
        .. CredentialPredicates,
    ];

    private static readonly HashSet<string> ExportsWithResult =
    [
        "chat-format/isLinkFrame",
        "chat-format/validateLinkFrame",
        "session-connect/validateAttachRequest",
        "session-connect/decideLocalAttach",
        "pw-ext-credential-format/pwExtCredentialName",
        "pw-ext-credential-format/parsePwExtCredentialRef",
        "pw-ext-credential-format/PW_EXT_CREDENTIAL_NAME",
        "pw-ext-credential-format/PW_EXT_CREDENTIAL_SITE",
        "credentials-format/validateCredentialName",
        "credentials-format/validateCredentialGrantPrefix",
        .. CredentialPredicates,
    ];

    private static readonly Dictionary<string, Dictionary<string, object>> ExpectedConstants = new()
    {
        ["chat-format"] = new()
        {
            ["CHAT_PROTOCOL_VERSION"] = ChatFormat.ProtocolVersion,
            ["CHAT_MAX_PAYLOAD_BYTES"] = ChatFormat.MaxPayloadBytes,
            ["CHAT_MAX_MESSAGE_BODY_BYTES"] = ChatFormat.MaxMessageBodyBytes,
            ["CHAT_MAX_MANIFEST_BYTES"] = ChatFormat.MaxManifestBytes,
            ["CHAT_MAX_ASSET_BYTES"] = ChatFormat.MaxAssetBytes,
            ["CHAT_DEFAULT_PORT"] = ChatFormat.DefaultPort,
            ["CHAT_PORT_FALLBACK_COUNT"] = ChatFormat.PortFallbackCount,
            ["CHAT_MARKER_KEY"] = ChatFormat.MarkerKey,
            ["CHAT_CODE_KEY"] = ChatFormat.CodeKey,
            ["CHAT_HEALTH_PATH"] = ChatFormat.HealthPath,
            ["CHAT_LEGACY_HEALTH_PATH"] = ChatFormat.LegacyHealthPath,
            ["CHAT_START_PATH"] = ChatFormat.StartPath,
            ["CHAT_STATUS_PATH"] = ChatFormat.StatusPath,
            ["CHAT_WS_PATH"] = ChatFormat.WsPath,
            ["CHAT_CLI_PATH"] = ChatFormat.CliPath,
            ["CHAT_ASSETS_PATH"] = ChatFormat.AssetsPath,
            ["CHAT_JOBS_PATH"] = ChatFormat.JobsPath,
            ["SERVICE_API_CREDENTIALS_PATH"] = ChatFormat.ServiceApiCredentialsPath,
            ["OVERWATCH_SESSION_ID"] = ChatFormat.OverwatchSessionId,
            ["OVERWATCH_MAX_LANES"] = ChatFormat.OverwatchMaxLanes,
            ["OVERWATCH_MAX_MERGES"] = ChatFormat.OverwatchMaxMerges,
            ["OVERWATCH_MR_MAX_LENGTH"] = ChatFormat.OverwatchMrMaxLength,
            ["OVERWATCH_ETA_MAX_LENGTH"] = ChatFormat.OverwatchEtaMaxLength,
            ["OVERWATCH_NEXT_MAX_LENGTH"] = ChatFormat.OverwatchNextMaxLength,
            ["OVERWATCH_URL_MAX_LENGTH"] = ChatFormat.OverwatchUrlMaxLength,
            ["OVERWATCH_MERGE_TITLE_MAX_LENGTH"] = ChatFormat.OverwatchMergeTitleMaxLength,
        },
        ["session-connect"] = new()
        {
            ["CHAT_ATTACH_PATH"] = SessionConnect.AttachPath,
            ["CHAT_CODE_PATH"] = SessionConnect.CodePath,
            ["CHAT_EXCHANGE_PATH"] = SessionConnect.ExchangePath,
            ["CHAT_SESSIONS_CLEAR_PATH"] = SessionConnect.SessionsClearPath,
            ["CHAT_SESSIONS_LOCAL_PATH"] = SessionConnect.SessionsLocalPath,
        },
        ["cli-wire"] = new()
        {
            ["CLI_SESSION_ID_HEADER"] = CliWire.SessionIdHeader,
            ["CLI_SESSION_TOKEN_HEADER"] = CliWire.SessionTokenHeader,
            ["CLI_GRANT_PREFIX_HEADER"] = CliWire.GrantPrefixHeader,
            ["CLI_GRANT_TOKEN_HEADER"] = CliWire.GrantTokenHeader,
            ["OWNER_TOKEN_HEADER"] = CliWire.OwnerTokenHeader,
            ["ASSET_FILENAME_HEADER"] = CliWire.AssetFilenameHeader,
        },
        ["pw-ext-credential-format"] = new() { ["PW_EXT_CREDENTIAL_PREFIX"] = PwExtCredentialFormat.Prefix },
        ["credentials-format"] = new()
        {
            ["CREDENTIAL_MAX_VALUE_BYTES"] = CredentialsFormat.MaxValueBytes,
            ["CREDENTIAL_MAX_META_BYTES"] = PwExtCredentialFormat.CredentialMaxMetaBytes,
            ["APPROVAL_KEY_CREDENTIAL"] = CredentialsFormat.ApprovalKeyCredential,
            ["APPROVAL_FIELD_MAX_BYTES"] = CredentialsFormat.ApprovalFieldMaxBytes,
            ["SECRET_PAGE_PATH"] = CredentialsFormat.SecretPagePath,
            ["SECRET_INTAKE_PATH"] = CredentialsFormat.SecretIntakePath,
            ["SECRET_CODE_KEY"] = CredentialsFormat.SecretCodeKey,
            ["SECRET_CODE_HEADER"] = CredentialsFormat.SecretCodeHeader,
            ["CREDENTIAL_EXEC_MAX_BINDINGS"] = CredentialsFormat.ExecMaxBindings,
            ["CREDENTIAL_EXEC_MAX_ARGS"] = CredentialsFormat.ExecMaxArgs,
            ["CREDENTIAL_EXEC_MAX_BYTES"] = CredentialsFormat.ExecMaxBytes,
            ["CREDENTIAL_SEALED_PREFIX"] = CredentialsFormat.SealedPrefix,
        },
    };

    public static readonly string[] HandFrameTypeNames =
    [
        "user-message", "ack", "agent-message", "progress", "command-invocation", "command-result",
        "manifest-publish", "session-list", "session-create", "session-pending", "keepalive", "session-close",
        "session-disconnect", "session-closed", "session-disconnected", "history-request", "history-response",
        "config-get", "config-set", "error", "config-result", "overwatch-state", "overwatch-open",
        "overwatch-open-result", "pw-ext-credential-store", "pw-ext-credential-stored", "pw-ext-credential-read",
        "pw-ext-credential-value", "pw-ext-stop", "phi-sites",
    ];

    public static readonly string[] HandInboundTypeNames =
    [
        "user-message", "command-invocation", "session-create", "session-close", "session-disconnect", "keepalive",
        "history-request", "config-get", "config-set", "overwatch-open-result", "pw-ext-credential-store",
        "pw-ext-credential-read", "pw-ext-stop",
    ];

    public static readonly string[] RequiredRows =
    [
        "frames/duplicate-key-last-wins",
        "frames/duplicate-key-last-wins-invalid",
        "frames/finite-number-1e400",
        "frames/lone-surrogate-escape",
        "frames/leading-byte-order-mark",
        "frames/size-at-limit-multibyte",
        "frames/size-over-limit-multibyte",
        "frames/type-absent",
        "frames/type-object",
        "frames/type-array",
        "frames/type-1e21",
        "frames/session-id-only-feff",
        "frames/session-id-only-line-separator",
        "frames/session-id-only-nel-accepted",
        "frames/session-id-only-zero-width-space-accepted",
        "frames/protocol-version-1.5-accepted",
        "frames/protocol-version-2pow53-plus-1-accepted",
        "chat-format/iso-final-line-feed",
        "chat-format/iso-non-ascii-digit",
        "chat-format/iso-leap-day",
        "chat-format/iso-non-leap-day",
        "chat-format/iso-offset-14-00",
        "chat-format/iso-offset-14-30",
        "chat-format/iso-fraction-four-digits",
        "chat-format/iso-second-60",
        "chat-format/iso-month-13",
        "chat-format/iso-no-timezone",
        "chat-format/iso-day-past-month-end",
        "chat-format/argv-whole-placeholder-final-line-feed",
        "chat-format/argv-whole-placeholder-non-ascii-digit",
        "pw-ext-credential-format/pw-name-final-line-feed",
        "pw-ext-credential-format/pw-name-non-ascii-digit",
        "pw-ext-credential-format/pw-site-final-line-feed",
        "pw-ext-credential-format/pw-site-non-ascii-digit",
        "credentials-format/credential-name-final-line-feed",
        "credentials-format/credential-name-non-ascii-digit",
        "credentials-format/grant-prefix-final-line-feed",
        "credentials-format/grant-prefix-non-ascii-digit",
        "proto-format/proto-identifier-final-line-feed",
        "proto-format/proto-identifier-non-ascii-digit",
    ];

    public static TheoryData<string, string> ValidatorKeys { get; } = Keys(ExpectedValidators);

    public static TheoryData<string, string> BorrowedKeys { get; } = Keys(BorrowedValidators);

    public static TheoryData<string> ConstantModules { get; } = new(ExpectedConstants.Keys);

    public static TheoryData<string> ManifestModules { get; } =
        new(new[] { "assert", "chat-format", "chat-frame", "session-connect", "pw-ext-credential-format", "credentials-format", "cli-wire" }.AsEnumerable());

    public static TheoryData<string, string> ResultKeys { get; } =
        Keys([.. ExpectedValidators.Concat(BorrowedValidators).Where(item => ExportsWithResult.Contains($"{item.Module}/{item.Export}"))]);

    public static TheoryData<string> HandTypes { get; } = new(HandFrameTypeNames.AsEnumerable());

    public static TheoryData<string> InboundHandTypes { get; } = new(HandInboundTypeNames.AsEnumerable());

    public static TheoryData<string> OutboundHandTypes { get; } = new(HandFrameTypeNames.Except(HandInboundTypeNames));

    public static TheoryData<string> RequiredRowKeys { get; } = new(RequiredRows.AsEnumerable());

    private static TheoryData<string, string> Keys((string Module, string Export)[] items)
    {
        var data = new TheoryData<string, string>();
        foreach (var (module, export) in items)
            data.Add(module, export);
        return data;
    }

    private static JsValue Mark(string module, string export) =>
        WireFixtures.Manifest.At("modules").At(module).At(export);

    private static IEnumerable<WireRow> RowsFor(string key) =>
        WireFixtures.AllRows().Where(row => row.Exports.Contains(key));

    [Theory]
    [MemberData(nameof(ValidatorKeys))]
    public void Manifest_ExportThatHoldsAValidator_IsMarkedValidator(string module, string export)
    {
        Assert.Equal("validator", Mark(module, export).Text("mark"));
    }

    [Theory]
    [MemberData(nameof(ValidatorKeys))]
    public void Fixtures_ExportMarkedValidator_HasAValidAndAnInvalidRow(string module, string export)
    {
        var rows = RowsFor($"{module}/{export}").ToList();

        Assert.Contains(rows, row => row.Valid);
        Assert.Contains(rows, row => !row.Valid);
    }

    [Theory]
    [MemberData(nameof(BorrowedKeys))]
    public void Fixtures_BorrowedExport_HasAValidAndAnInvalidRow(string module, string export)
    {
        var rows = RowsFor($"{module}/{export}").ToList();

        Assert.Contains(rows, row => row.Valid);
        Assert.Contains(rows, row => !row.Valid);
    }

    [Theory]
    [MemberData(nameof(ValidatorKeys))]
    public void Fixtures_InvalidRowOfAValidator_CarriesTheBunErrorTextExceptForPredicates(string module, string export)
    {
        var key = $"{module}/{export}";

        foreach (var row in RowsFor(key).Where(row => !row.Valid && !row.ParseFails))
        {
            if (ExportsWithoutErrorText.Contains(key))
                Assert.Null(row.Error);
            else
                Assert.False(string.IsNullOrEmpty(row.Error), $"{row} has no error text");
        }
    }

    [Theory]
    [MemberData(nameof(ResultKeys))]
    public void Fixtures_ExportWithAComputedResult_CarriesTheResultInEveryRow(string module, string export)
    {
        var key = $"{module}/{export}";

        var rows = RowsFor(key).Where(row => row.Valid || ExportsWithoutErrorText.Contains(key)).ToList();

        Assert.NotEmpty(rows);
        Assert.All(rows, row => Assert.NotNull(row.Result));
    }

    [Theory]
    [MemberData(nameof(ManifestModules))]
    public void Manifest_EveryExportOfARegisteredModule_HasAKnownMark(string module)
    {
        var exports = WireFixtures.Manifest.At("modules").At(module).Properties;

        Assert.NotEmpty(exports);
        foreach (var export in exports)
        {
            var mark = export.Value.Text("mark");
            var known = mark is "validator" or "constant" or "not-ported" || OwnedPattern().IsMatch(mark);
            Assert.True(known, $"{module}/{export.Key} has the mark {mark}");
            if (mark is "not-ported" || mark.StartsWith("owned-by-slice-", StringComparison.Ordinal))
                Assert.False(string.IsNullOrWhiteSpace(export.Value.TextOrNull("reason")), $"{module}/{export.Key} has no reason");
            if (mark == "constant")
                Assert.True(export.Value.TryGetProperty("value", out _), $"{module}/{export.Key} has no value");
        }
    }

    [Theory]
    [MemberData(nameof(ConstantModules))]
    public void Manifest_ConstantsOfAModule_AreMarkedConstantAndEqualToTheCSharpValue(string module)
    {
        var marks = WireFixtures.Manifest.At("modules").At(module);

        foreach (var (export, actual) in ExpectedConstants[module])
        {
            var entry = marks.At(export);
            Assert.Equal("constant", entry.Text("mark"));
            var expected = entry.At("value");
            if (expected.Kind == JsKind.String)
                Assert.Equal(expected.AsString(), (string)actual);
            else
                Assert.Equal(expected.AsNumber(), Convert.ToDouble(actual, System.Globalization.CultureInfo.InvariantCulture));
        }
    }

    [Theory]
    [MemberData(nameof(ConstantModules))]
    public void Manifest_ConstantMark_HasACSharpCounterpart(string module)
    {
        var marks = WireFixtures.Manifest.At("modules").At(module).Properties;

        var unmapped = marks
            .Where(export =>
                export.Value.Text("mark") == "constant"
                && !ExpectedConstants[module].ContainsKey(export.Key)
                && !NonScalarConstants.Contains(export.Key)
            )
            .Select(export => export.Key);

        Assert.Empty(unmapped);
    }

    [Fact]
    public void Manifest_PwExtCredentialSources_EqualTheCSharpList()
    {
        var entry = Mark("pw-ext-credential-format", "PW_EXT_CREDENTIAL_SOURCES");

        Assert.Equal("constant", entry.Text("mark"));
        Assert.Equal(entry.At("value").Items.Select(item => item.AsString()), PwExtCredentialFormat.Sources);
    }

    [Fact]
    public void Manifest_ReservedCredentialPrefixes_EqualTheCSharpList()
    {
        var entry = Mark("credentials-format", "RESERVED_CREDENTIAL_PREFIXES");

        Assert.Equal("constant", entry.Text("mark"));
        Assert.Equal(entry.At("value").Items.Select(item => item.AsString()), CredentialsFormat.ReservedPrefixes);
    }

    [Fact]
    public void Manifest_ApprovalFieldCounts_EqualTheCSharpCountOfEachPurpose()
    {
        var entry = Mark("credentials-format", "APPROVAL_FIELD_COUNTS");

        Assert.Equal("constant", entry.Text("mark"));
        Assert.Equal(["approval", "statcache"], entry.At("value").Properties.Select(property => property.Key));
        foreach (var property in entry.At("value").Properties)
            Assert.Equal(property.Value.AsNumber(), CredentialsFormat.ApprovalFieldCount(property.Key));
    }

    [Fact]
    public void Manifest_ChatFrameRulesAndTypeSets_AreOwnedByTheRelaySlice()
    {
        foreach (var export in new[] { "CHAT_FRAME_RULES", "CHAT_FRAME_TYPES", "INBOUND_FRAME_TYPES" })
            Assert.Equal("owned-by-slice-12", Mark("chat-frame", export).Text("mark"));
    }

    [Fact]
    public void Manifest_EmittedFrameTypeSets_HoldTheHandTypes()
    {
        var frameTypes = WireFixtures.Manifest.List("frameTypes").Select(item => item.AsString()).ToList();
        var inboundTypes = WireFixtures.Manifest.List("inboundTypes").Select(item => item.AsString()).ToList();

        Assert.Equal(HandFrameTypeNames.Order(StringComparer.Ordinal), frameTypes.Order(StringComparer.Ordinal));
        Assert.Equal(HandInboundTypeNames.Order(StringComparer.Ordinal), inboundTypes.Order(StringComparer.Ordinal));
    }

    [Theory]
    [MemberData(nameof(HandTypes))]
    public void Fixtures_EveryHandFrameType_HasAValidAndAnInvalidFrame(string type)
    {
        var rows = WireFixtures.Rows("frames").Where(row => row.Type == type && row.Primary == "chat-frame/validateChatFrame").ToList();

        Assert.Contains(rows, row => row.Valid);
        Assert.Contains(rows, row => !row.Valid && !row.ParseFails);
    }

    [Theory]
    [MemberData(nameof(InboundHandTypes))]
    public void Fixtures_EveryInboundHandType_HasAMissingTokenFrameAndAValidFrameWithAToken(string type)
    {
        var rows = WireFixtures.Rows("frames").Where(row => row.Type == type).ToList();

        Assert.Contains(rows, row => row.Category == "inbound-token-missing" && !row.Valid);
        Assert.Contains(rows, row => row.Valid && row.Direction == "inbound" && row.Secrets.Count > 0);
    }

    [Theory]
    [MemberData(nameof(OutboundHandTypes))]
    public void Fixtures_EveryOutboundHandType_HasAFrameWithATokenThatFails(string type)
    {
        var rows = WireFixtures.Rows("frames").Where(row => row.Type == type && row.Category == "outbound-token").ToList();

        Assert.NotEmpty(rows);
        Assert.All(rows, row => Assert.False(row.Valid));
    }

    [Theory]
    [InlineData("inbox")]
    [InlineData("proto")]
    [InlineData("pw-ext")]
    public void Fixtures_EachRelayFeature_HasARowThatTheRatifiedDiscriminantsErrorRefuses(string feature)
    {
        var rows = WireFixtures.Rows("frames").Where(row => row.Category == "relay-seam" && row.TextOf("feature") == feature).ToList();

        Assert.NotEmpty(rows);
        Assert.All(rows, row => Assert.False(row.Valid));
        Assert.All(rows, row => Assert.DoesNotContain(row.Type!, WireFixtures.Manifest.List("frameTypes").Select(item => item.AsString())));
    }

    [Theory]
    [MemberData(nameof(RequiredRowKeys))]
    public void Fixtures_NamedEdgeRow_IsPresent(string key)
    {
        var split = key.IndexOf('/', StringComparison.Ordinal);

        var rows = WireFixtures.Rows(key[..split]).Where(row => row.Name == key[(split + 1)..]);

        Assert.Single(rows);
    }

    [Fact]
    public void Fixtures_SizeRows_HoldTheLimitAndOneByteOver()
    {
        var atLimit = WireFixtures.Row("frames", "size-at-limit-multibyte");
        var over = WireFixtures.Row("frames", "size-over-limit-multibyte");

        Assert.Equal(ChatFormat.MaxPayloadBytes, atLimit.Json.Long("bytes"));
        Assert.Equal(ChatFormat.MaxPayloadBytes + 1, over.Json.Long("bytes"));
        Assert.True(atLimit.Valid);
        Assert.False(over.Valid);
        Assert.Contains(ChatFormat.MaxPayloadBytes.ToString(System.Globalization.CultureInfo.InvariantCulture), over.Error, StringComparison.Ordinal);
    }

    [Fact]
    public void Fixtures_RowNames_AreUniqueWithinAFile()
    {
        foreach (var file in WireFixtures.RowFiles)
        {
            var duplicates = WireFixtures.Rows(file).GroupBy(row => row.Name).Where(group => group.Count() > 1).Select(group => group.Key);

            Assert.Empty(duplicates);
        }
    }

    [Fact]
    public void Fixtures_SecretRows_ExistInEnoughNumberToCheckErrorTexts()
    {
        var withSecrets = WireFixtures.AllRows().Where(row => row.Secrets.Count > 0).ToList();

        Assert.True(withSecrets.Count(row => !row.Valid) >= 6, "too few invalid rows hold a secret");
        Assert.True(withSecrets.Count(row => row.Valid) >= 6, "too few valid rows hold a secret");
        Assert.Contains(withSecrets, row => row.Exports.Contains("pw-ext-credential-format/validatePwExtCredentialStore") && !row.Valid);
        Assert.Contains(withSecrets, row => row.Exports.Contains("credentials-format/validateCredentialValue") && !row.Valid);
    }

    [GeneratedRegex(@"^owned-by-slice-\d+$")]
    private static partial Regex OwnedPattern();
}
