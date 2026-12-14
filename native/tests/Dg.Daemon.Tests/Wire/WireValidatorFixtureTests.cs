using System.Text;
using Dg.Core.Json;
using Dg.Daemon.Credentials;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Tests.Wire;

public sealed class WireValidatorFixtureTests
{
    private static readonly Dictionary<string, Func<string, bool>> ScannerExports = new()
    {
        ["pw-ext-credential-format/PW_EXT_CREDENTIAL_NAME"] = PwExtCredentialFormat.IsName,
        ["pw-ext-credential-format/PW_EXT_CREDENTIAL_SITE"] = PwExtCredentialFormat.IsSite,
        ["credentials-format/CREDENTIAL_NAME_PATTERN"] = PwExtCredentialFormat.IsCredentialName,
        ["credentials-format/CREDENTIAL_GRANT_PREFIX_PATTERN"] = CredentialsFormat.IsGrantPrefix,
        ["credentials-format/APPROVAL_MAC"] = CredentialsFormat.IsMac,
        ["credentials-format/APPROVAL_KEY"] = ApprovalSigner.IsKey,
    };

    public static TheoryData<string, string> ValidRows { get; } = WireFixtures.Names(row => !row.ParseFails && row.Valid);

    public static TheoryData<string, string> InvalidRows { get; } = WireFixtures.Names(row => !row.ParseFails && !row.Valid);

    public static TheoryData<string, string> ParseFailRows { get; } = WireFixtures.Names(row => row.ParseFails);

    public static TheoryData<string, string> MeasuredRows { get; } = WireFixtures.Names(row => row.Json.TryGetProperty("bytes", out _));

    public static TheoryData<string, string> SecretRows { get; } = WireFixtures.Names(row => row.Secrets.Count > 0);

    public static TheoryData<string, string> AllParsedRows { get; } = WireFixtures.Names(row => !row.ParseFails);

    public static TheoryData<string, string> DivergenceRows { get; } =
        WireFixtures.Names(row => row.Json.TextOrNull("divergence") is not null);

    public static TheoryData<string, string> AcceptedScannerRows { get; } =
        WireFixtures.Names(row => ScannerExports.ContainsKey(row.Primary) && row.Valid);

    public static TheoryData<string, string> AcceptedIsoRows { get; } =
        WireFixtures.Names(row => row.Primary == "chat-format/validateIsoTimestamp" && row.Valid);

    public static TheoryData<string, string> AbsentRows { get; } = WireFixtures.Names(row => row.Absent);

    private const string NativeIsoOnly = "native-iso-only";

    [Theory]
    [MemberData(nameof(ValidRows))]
    public void Validate_ValidFixture_IsAccepted(string file, string name)
    {
        var row = WireFixtures.Row(file, name);

        var outcome = WireRunner.Run(row);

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
    public void Validate_InvalidFixture_ReturnsTheErrorTextOfTheFixture(string file, string name)
    {
        var row = WireFixtures.Row(file, name);

        var outcome = WireRunner.Run(row);

        Assert.False(outcome.Ok, $"{row}: accepted");
        Assert.Equal(row.Error, outcome.Error);
        if (row.Result is { } expected)
        {
            Assert.NotNull(outcome.Result);
            Assert.True(WireFixtures.Same(expected, outcome.Result), $"{row}: result differs");
        }
    }

    [Theory]
    [MemberData(nameof(ParseFailRows))]
    public void Parse_FixtureThatBunCannotParse_IsRejectedByJsJson(string file, string name)
    {
        var row = WireFixtures.Row(file, name);

        Assert.False(JsJson.TryParse(Encoding.UTF8.GetBytes(row.InputText()), out _), $"{row}: parsed");
    }

    [Theory]
    [MemberData(nameof(MeasuredRows))]
    public void Reserialize_MeasuredFixture_HasTheByteCountOfBun(string file, string name)
    {
        var row = WireFixtures.Row(file, name);

        var parsed = row.Parsed();

        Assert.NotNull(parsed);
        Assert.Equal(row.Json.Long("bytes"), JsJson.ByteCount(parsed));
    }

    [Theory]
    [MemberData(nameof(SecretRows))]
    public void Validate_RowWithSecrets_PutsNoSecretIntoAnErrorText(string file, string name)
    {
        var row = WireFixtures.Row(file, name);

        var outcome = WireRunner.Run(row);

        foreach (var secret in row.Secrets)
        {
            Assert.DoesNotContain(secret, outcome.Error ?? string.Empty, StringComparison.Ordinal);
            Assert.DoesNotContain(secret, row.Error ?? string.Empty, StringComparison.Ordinal);
        }
    }

    [Theory]
    [MemberData(nameof(AllParsedRows))]
    public void Validate_AnyFixtureInput_ReturnsAResultAndNeverThrows(string file, string name)
    {
        var row = WireFixtures.Row(file, name);

        var exception = Record.Exception(() => WireRunner.Run(row));

        Assert.Null(exception);
    }

    [Fact]
    public void Fixtures_LegacyExpiresAtForms_ExistAsNativeIsoOnlyDivergences()
    {
        var rows = WireFixtures.Rows("credentials-format").Where(row => row.Json.TextOrNull("divergence") == NativeIsoOnly).ToList();

        Assert.True(rows.Count >= 6, "too few legacy expiresAt divergence rows");
        Assert.All(rows, row => Assert.Equal("credentials-format/validateCredentialMeta", row.Primary));
        Assert.Contains(rows, row => row.Name == "meta-expires-legacy-month-name");
        Assert.Contains(rows, row => row.Name == "meta-expires-legacy-slashes");
        Assert.Contains(rows, row => row.Name == "meta-expires-legacy-space-time");
    }

    [Fact]
    public void Fixtures_EveryDivergenceRow_IsNativeIsoOnlyAndRecordsTheBunIsoText()
    {
        var isoText = WireFixtures.Row("credentials-format", "meta-expires-garbage").Error;

        Assert.NotNull(isoText);
        foreach (var file in WireFixtures.RowFiles)
        {
            foreach (var row in WireFixtures.Rows(file).Where(row => row.Json.TextOrNull("divergence") is not null))
            {
                Assert.Equal(NativeIsoOnly, row.Json.TextOrNull("divergence"));
                Assert.False(row.Valid);
                Assert.Equal(isoText, row.Error);
            }
        }
    }

    [Theory]
    [MemberData(nameof(DivergenceRows))]
    public void ValidateCredentialMeta_LegacyExpiresAtThatBunAccepts_IsRejectedWithTheBunIsoText(string file, string name)
    {
        var row = WireFixtures.Row(file, name);
        var isoText = WireFixtures.Row("credentials-format", "meta-expires-garbage").Error;

        var result = PwExtCredentialFormat.ValidateCredentialMeta(row.Parsed());

        Assert.False(result.IsOk, $"{row}: accepted");
        Assert.Equal(isoText, result.Error);
    }

    [Theory]
    [MemberData(nameof(AcceptedScannerRows))]
    public void HandScanner_AcceptedFixtureWithAppendedLineFeedOrNonAsciiDigit_IsRejected(string file, string name)
    {
        var row = WireFixtures.Row(file, name);
        var scanner = ScannerExports[row.Primary];
        var accepted = row.Parsed()!.AsString();

        Assert.True(scanner(accepted));
        Assert.False(scanner(accepted + "\n"), $"{row}: final line feed");
        Assert.False(scanner(accepted + "\r\n"), $"{row}: final carriage return line feed");
        Assert.False(scanner("\n" + accepted), $"{row}: leading line feed");
        Assert.False(scanner(accepted + "\u0661"), $"{row}: Arabic-Indic digit");
        Assert.False(scanner(accepted + "\uff11"), $"{row}: fullwidth digit");
    }

    [Theory]
    [MemberData(nameof(AcceptedIsoRows))]
    public void ValidateIsoTimestamp_AcceptedFixtureWithAFinalLineFeed_IsRejectedWithTheFixtureText(string file, string name)
    {
        var row = WireFixtures.Row(file, name);
        var rejected = WireFixtures.Row(file, "iso-final-line-feed");
        var path = row.Path!;

        var result = ChatFormat.ValidateIsoTimestamp(
            WireFixtures.Build(w => w.WriteStringValue(row.Parsed()!.AsString() + "\n")),
            path
        );

        Assert.False(result.IsOk, $"{row}: accepted");
        Assert.Equal(rejected.Error!.Replace(rejected.Path!, path, StringComparison.Ordinal), result.Error);
    }

    [Theory]
    [MemberData(nameof(AbsentRows))]
    public void Validate_AbsentValue_ReturnsTheFixtureResultWithoutThrowing(string file, string name)
    {
        var row = WireFixtures.Row(file, name);
        Outcome outcome = default;

        var exception = Record.Exception(() => outcome = WireRunner.Run(row));

        Assert.Null(exception);
        Assert.Equal(row.Valid, outcome.Ok);
        Assert.Equal(row.Error, outcome.Error);
    }

    [Fact]
    public void Fixtures_DecideLocalAttach_ReachesEveryDecision()
    {
        var results = WireFixtures
            .Rows("session-connect")
            .Where(row => row.Primary == "session-connect/decideLocalAttach")
            .Select(row => row.Result!)
            .ToList();

        Assert.Contains(results, result => result.Text("action") == "reject" && result.Long("status") == 400);
        Assert.Contains(results, result => result.Text("action") == "reject" && result.Long("status") == 404);
        Assert.Contains(results, result => result.Text("action") == "return" && result.List("sessionIds").Count == 1);
    }

    [Fact]
    public void WireResult_Failed_PrintsTheErrorAndNeverThrowsOnAccess()
    {
        var failed = WireResult<string>.Fail("p must be string");

        Assert.False(failed.IsOk);
        Assert.Equal("p must be string", failed.Error);
        Assert.Contains("p must be string", failed.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public void WireResult_Ok_PrintsNoValueAndHasNoError()
    {
        var value = "value-that-must-not-print";

        var ok = WireResult<string>.Ok(value);

        Assert.True(ok.IsOk);
        Assert.Null(ok.Error);
        Assert.Equal(value, ok.Value);
        Assert.DoesNotContain(value, ok.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public void WireResult_FailWithNullError_Throws()
    {
        Assert.Throws<ArgumentNullException>(() => WireResult<string>.Fail(null!));
    }
}
