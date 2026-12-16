using System.Text;
using Dg.Core.Credentials;
using Dg.Core.Json;
using Dg.Daemon.Wire;
using Dg.Tests.Shared;

namespace Dg.Daemon.Tests.Wire;

public sealed class InboxFormatTests
{
    private const int ResponseLimit = 786_432;
    private const int MessageCount = 180;
    private const string CacheValue = "CACHE-VALUE-7f3a9c-oauth-refresh";
    private const string ResponseOverError = "inbox browser response exceeds 786432 bytes";
    private const string RequestIdError = "inbox CLI request.requestId must be a non-empty string of at most 128 bytes";

    public static TheoryData<string> WhitespaceOnlyTexts { get; } = ["\u00a0", "\ufeff", "\u2028", "\u2029", "\u3000", "\t\n", "\u1680", "\u000b"];

    public static TheoryData<string> NonWhitespaceTexts { get; } = ["\u0085", "\u200b", "\u180e"];

    public static TheoryData<string> BrowserRequestsAccepted { get; } =
        [
            """{"operation":"list-folders"}""",
            """{"operation":"list-messages","page":1.0,"pageSize":200}""",
            """{"operation":"mark-read","messageIds":["a"]}""",
            """{"operation":"create-folder","name":"n","type":"label"}""",
            """{"operation":"create-filter","name":"n","sieve":"","enabled":true}""",
            """{"operation":"reorder-filters","ids":["a"]}""",
            """{"operation":"update-filter","id":"i"}""",
            """{"operation":"list-folders","tabId":2147483647}""",
        ];

    public static TheoryData<string, string> BrowserRequestsRefused { get; } =
        new()
        {
            { """{"operation":"nope"}""", "inbox browser request.operation must be one of session-status, list-folders, list-filters, list-messages, create-folder, rename-folder, delete-folder, create-filter, update-filter, delete-filter, reorder-filters, move-messages, mark-read, unlabel-messages" },
            { "null", "inbox browser request must be an object" },
            { """{"operation":"list-messages","page":1.5}""", "inbox browser request.page must be an integer between 0 and 1000000" },
            { """{"operation":"list-messages","page":1000001}""", "inbox browser request.page must be an integer between 0 and 1000000" },
            { """{"operation":"list-messages","pageSize":201}""", "inbox browser request.pageSize must be an integer between 1 and 200" },
            { """{"operation":"list-messages","pageSize":0}""", "inbox browser request.pageSize must be an integer between 1 and 200" },
            { """{"operation":"list-folders","page":1}""", "inbox browser request.page is not supported" },
            { """{"operation":"list-folders","folderId":"f"}""", "inbox browser request.folderId is not supported" },
            { """{"operation":"move-messages","messageIds":["a"],"targetFolderId":"f","bogus":1}""", "inbox browser request.bogus is not supported" },
            { """{"operation":"move-messages","messageIds":[],"targetFolderId":"f"}""", "inbox browser request.messageIds must be an array of 1 to 200 strings" },
            { """{"operation":"mark-read"}""", "inbox browser request.messageIds must be an array of 1 to 200 strings" },
            { """{"operation":"move-messages","messageIds":["a"]}""", "inbox browser request.targetFolderId must be a non-empty string of at most 1024 bytes" },
            { """{"operation":"unlabel-messages","messageIds":["a"]}""", "inbox browser request.labelId must be a non-empty string of at most 1024 bytes" },
            { """{"operation":"create-folder","name":"n","type":"x"}""", "inbox browser request.type must be one of folder, label" },
            { """{"operation":"rename-folder","id":"i","name":"n","moveToRoot":true,"parentId":"p"}""", "inbox browser request.moveToRoot conflicts with parentId" },
            { """{"operation":"rename-folder","id":"i","name":"n","moveToRoot":"yes"}""", "inbox browser request.moveToRoot must be a boolean" },
            { """{"operation":"create-filter","name":"n","sieve":5}""", "inbox browser request.sieve must be a string of at most 65536 bytes" },
            { """{"operation":"create-filter","name":"n","enabled":1}""", "inbox browser request.enabled must be a boolean" },
            { """{"operation":"reorder-filters","ids":[]}""", "inbox browser request.ids must be an array of 1 to 1000 strings" },
            { """{"operation":"delete-filter"}""", "inbox browser request.id must be a non-empty string of at most 1024 bytes" },
            { """{"operation":"delete-folder","id":"  "}""", "inbox browser request.id must be a non-empty string of at most 1024 bytes" },
            { """{"operation":"list-folders","tabId":-1}""", "inbox browser request.tabId must be an integer between 0 and 2147483647" },
            { """{"operation":"list-folders","tabId":2147483648}""", "inbox browser request.tabId must be an integer between 0 and 2147483647" },
            { """{"operation":"list-folders","accountHint":""}""", "inbox browser request.accountHint must be a non-empty string of at most 1024 bytes" },
            { """{"operation":"list-folders","accountHint":null}""", "inbox browser request.accountHint must be a non-empty string of at most 1024 bytes" },
        };

    public static TheoryData<string, string> ProfileRefusals { get; } =
        new()
        {
            { """{"provider":"gmail","tabId":1.5}""", "inbox profile.tabId must be an integer between 0 and 2147483647" },
            { """{"provider":"gmail","extra":1}""", "inbox profile.extra is not supported" },
            { """{"provider":"gmail","gmail":{"pageSize":501}}""", "inbox profile.gmail.pageSize must be an integer between 1 and 500" },
            { """{"provider":"outlook","outlook":{"pageSize":201}}""", "inbox profile.outlook.pageSize must be an integer between 1 and 200" },
            { """{"provider":"gmail","gmail":{"tenantId":"x"}}""", "inbox profile.gmail.tenantId is not supported" },
            { """{"provider":"gmail","gmail":{"accessToken":"x"}}""", "inbox profile.gmail.accessToken is not supported" },
            { """{"provider":"gmail","gmail":{"clientSecretEnv":"1ab"}}""", "inbox profile.gmail.clientSecretEnv must name an environment variable" },
            { """{"provider":"gmail","gmail":{"clientSecretEnv":"ab\n"}}""", "inbox profile.gmail.clientSecretEnv must name an environment variable" },
            { """{"provider":"gmail","gmail":{"authMode":"silent"}}""", "inbox profile.gmail.authMode must be one of browser, device-code, env" },
            { """{"provider":"x"}""", "inbox provider must be one of protonmail, gmail, outlook" },
        };

    public static TheoryData<string> ProfileAcceptances { get; } =
        [
            """{"provider":"gmail"}""",
            """{"provider":"gmail","tabId":1.0}""",
            """{"provider":"gmail","gmail":{"pageSize":500}}""",
            """{"provider":"outlook","outlook":{"tenantId":"x","authMode":"silent"}}""",
            """{"provider":"protonmail","accountHint":"0","tabId":0}""",
        ];

    public static TheoryData<string, string> TimeoutRefusals { get; } =
        new()
        {
            { "0", "inbox CLI request.timeoutMs must be an integer between 1 and 120000" },
            { "-1", "inbox CLI request.timeoutMs must be an integer between 1 and 120000" },
            { "120001", "inbox CLI request.timeoutMs must be an integer between 1 and 120000" },
            { "900001", "inbox CLI request.timeoutMs must be an integer between 1 and 120000" },
            { "1e400", "inbox CLI request.timeoutMs must be an integer between 1 and 120000" },
            { "\"5\"", "inbox CLI request.timeoutMs must be an integer between 1 and 120000" },
            { "1.5", "inbox CLI request.timeoutMs must be an integer between 1 and 120000" },
            { "null", "inbox CLI request.timeoutMs must be an integer between 1 and 120000" },
        };

    private static JsValue Parse(string json) => JsJson.Parse(Encoding.UTF8.GetBytes(json));

    private static string JsonText(string value) => ProtoInboxFixtures.Quote(value);

    private static string Cli(string members) =>
        $$"""{"type":"cli-inbox-request","requestId":"r","operation":"profile-list"{{members}}}""";

    private static string CliWithRequestId(string rawRequestId) =>
        $$"""{"type":"cli-inbox-request","requestId":{{rawRequestId}},"operation":"profile-list"}""";

    private static string CacheSet(string cache) =>
        $$"""{"type":"cli-inbox-request","requestId":"r","operation":"cache-set","name":"acct","provider":"gmail","cache":{{JsonText(cache)}}}""";

    private static string Message(int index, int fromExtra, string snippet) =>
        $$"""{"id":"m{{index:D3}}","from":"f{{new string('f', fromExtra)}}","subject":"s","snippet":"{{snippet}}","folderId":"f"}""";

    private static string Messages(int target, bool loneSurrogate)
    {
        var fullSnippet = new string('x', 4096);
        var firstSnippet = loneSurrogate ? "\\ud800" + new string('x', 4090) : fullSnippet;
        var baseText = Join(Enumerable.Range(0, MessageCount).Select(i => Message(i, 0, i == 0 ? firstSnippet : fullSnippet)));
        var baseBytes = Encoding.UTF8.GetByteCount(Wrap(baseText, string.Empty, "false"));
        var extra = target - baseBytes;
        Assert.InRange(extra, 0, MessageCount * 2047);
        var parts = Enumerable.Range(0, MessageCount).Select(i => Message(i, extra / MessageCount + (i < extra % MessageCount ? 1 : 0), i == 0 ? firstSnippet : fullSnippet));
        return Join(parts);
    }

    private static string Join(IEnumerable<string> parts) => string.Join(",", parts);

    private static string Wrap(string messages, string leading, string hasMore) =>
        $$"""{{{leading}}"messages":[{{messages}}],"hasMore":{{hasMore}}}""";

    private static string Spaced(string messages) => Wrap(messages.Replace("},{", "} ,\n\t{", StringComparison.Ordinal), string.Empty, "false").Replace(",\"hasMore\"", " ,\r\n \"hasMore\"", StringComparison.Ordinal);

    private static string Duplicated(string messages) => Wrap(messages, "\"hasMore\":true,", "false");

    public static TheoryData<string, int> BoundaryInputs()
    {
        var data = new TheoryData<string, int>();
        foreach (var variant in new[] { "compact", "white-space", "duplicate-key", "lone-surrogate" })
        foreach (var target in new[] { ResponseLimit, ResponseLimit + 1 })
            data.Add(variant, target);
        return data;
    }

    private static string BoundaryInput(string variant, int target)
    {
        var messages = Messages(target, loneSurrogate: variant == "lone-surrogate");
        return variant switch
        {
            "white-space" => Spaced(messages),
            "duplicate-key" => Duplicated(messages),
            _ => Wrap(messages, string.Empty, "false"),
        };
    }

    [Theory]
    [MemberData(nameof(BoundaryInputs))]
    public void ValidateBrowserResponse_ReserializedLengthAtAndOverTheLimit_GivesTheBunVerdictWhateverTheReceivedLength(string variant, int target)
    {
        var input = Encoding.UTF8.GetBytes(BoundaryInput(variant, target));

        var result = InboxFormat.ValidateBrowserResponse(input);

        if (target == ResponseLimit)
            Assert.True(result.IsOk, $"{variant}: rejected with {result.Error}");
        else
            Assert.Equal(ResponseOverError, result.Error);
    }

    [Fact]
    public void ValidateBrowserResponse_BoundaryInputs_DifferInReceivedLengthFromTheReserializedLength()
    {
        var spaced = Encoding.UTF8.GetByteCount(BoundaryInput("white-space", ResponseLimit));
        var duplicated = Encoding.UTF8.GetByteCount(BoundaryInput("duplicate-key", ResponseLimit));
        var compact = Encoding.UTF8.GetByteCount(BoundaryInput("compact", ResponseLimit));

        Assert.Equal(ResponseLimit, compact);
        Assert.True(spaced > ResponseLimit);
        Assert.True(duplicated > ResponseLimit);
    }

    [Fact]
    public void ValidateFrame_ResultWhoseDataIsAtTheLimit_ReturnsTheRequestIdAndOk()
    {
        var data = BoundaryInput("compact", ResponseLimit);
        var frame = $$"""{"type":"inbox-browser-result","sessionId":"s","protocolVersion":1,"token":"t","requestId":"req-4","ok":true,"data":{{data}}}""";

        var result = InboxFormat.ValidateFrame("inbox-browser-result", Encoding.UTF8.GetBytes(frame), "chat frame");

        Assert.True(result.IsOk, result.Error);
        Assert.Equal("req-4", result.Value.RequestId);
        Assert.True(result.Value.Ok);
    }

    [Fact]
    public void ValidateBrowserResponse_ResultAtTheLimit_AllocatesLessThanOnePayloadBuffer()
    {
        var bytes = Encoding.UTF8.GetBytes(BoundaryInput("compact", ResponseLimit));
        string? error = null;

        var allocated = AllocationProbe.BytesPerOp(() => error = InboxFormat.ValidateBrowserResponse(bytes).Error, iterations: 10, warmup: 3);

        Assert.Null(error);
        Assert.True(allocated < ResponseLimit / 8, $"the validator allocated {allocated} bytes per call for a {bytes.Length} byte payload");
    }

    [Theory]
    [InlineData("""{"folders":[]}""")]
    [InlineData("""{"folder":{"id":"a","name":"b","total":1.0}}""")]
    [InlineData("""{"hasMore":true}""")]
    [InlineData("""{"filter":{"id":"a","name":"b","enabled":true,"conditions":[],"actions":[],"sequence":0}}""")]
    [InlineData("""{"messages":[{"id":"a","from":"","subject":"","snippet":"","folderId":"f","read":true,"categories":["c"]}]}""")]
    public void ValidateBrowserResponse_SmallValidResponse_IsAccepted(string json)
    {
        var result = InboxFormat.ValidateBrowserResponse(Encoding.UTF8.GetBytes(json));

        Assert.True(result.IsOk, result.Error);
    }

    [Theory]
    [InlineData("""{"folder":{"id":"a","name":"b","total":1.5}}""", "inbox folder.total must be an integer between 0 and 9007199254740991")]
    [InlineData("""{"folder":{"id":"a","name":"b","type":"x"}}""", "inbox folder.type must be one of folder, label, system")]
    [InlineData("""{"hasMore":1}""", "inbox browser response.hasMore must be a boolean")]
    [InlineData("""{"extra":1}""", "inbox browser response.extra is not supported")]
    [InlineData("null", "inbox browser response must be an object")]
    [InlineData("[]", "inbox browser response must be an object")]
    [InlineData("""{"filter":{"id":"a","name":"b","enabled":1,"conditions":[],"actions":[]}}""", "inbox filter.enabled must be a boolean")]
    [InlineData("""{"messages":[{"id":"a","from":"f","subject":"s","snippet":"x","folderId":"f","isRead":"yes"}]}""", "inbox message.isRead must be a boolean")]
    public void ValidateBrowserResponse_BranchOfTheBunValidator_GivesTheBunText(string json, string expected)
    {
        var result = InboxFormat.ValidateBrowserResponse(Encoding.UTF8.GetBytes(json));

        Assert.False(result.IsOk);
        Assert.Equal(expected, result.Error);
    }

    [Fact]
    public void ValidateBrowserResponse_ArraysAtAndOverTheirItemLimits_GiveTheBunText()
    {
        var folderItem = """{"id":"a","name":"b"}""";
        var messageItem = """{"id":"a","from":"","subject":"","snippet":"","folderId":"f"}""";
        string folders(int count) => "{\"folders\":[" + string.Join(",", Enumerable.Repeat(folderItem, count)) + "]}";
        string messages(int count) => "{\"messages\":[" + string.Join(",", Enumerable.Repeat(messageItem, count)) + "]}";

        var foldersAt = InboxFormat.ValidateBrowserResponse(Encoding.UTF8.GetBytes(folders(2000)));
        var foldersOver = InboxFormat.ValidateBrowserResponse(Encoding.UTF8.GetBytes(folders(2001)));
        var messagesAt = InboxFormat.ValidateBrowserResponse(Encoding.UTF8.GetBytes(messages(200)));
        var messagesOver = InboxFormat.ValidateBrowserResponse(Encoding.UTF8.GetBytes(messages(201)));

        Assert.True(foldersAt.IsOk, foldersAt.Error);
        Assert.Equal("inbox browser response.folders must be an array of at most 2000 items", foldersOver.Error);
        Assert.True(messagesAt.IsOk, messagesAt.Error);
        Assert.Equal("inbox browser response.messages must be an array of at most 200 items", messagesOver.Error);
    }

    [Theory]
    [MemberData(nameof(BrowserRequestsAccepted))]
    public void ValidateBrowserRequest_NamedOperation_IsAccepted(string json)
    {
        var result = InboxFormat.ValidateBrowserRequest(Parse(json));

        Assert.True(result.IsOk, result.Error);
    }

    [Theory]
    [MemberData(nameof(BrowserRequestsRefused))]
    public void ValidateBrowserRequest_BranchOfTheBunValidator_GivesTheBunText(string json, string expected)
    {
        var result = InboxFormat.ValidateBrowserRequest(Parse(json));

        Assert.False(result.IsOk);
        Assert.Equal(expected, result.Error);
    }

    [Fact]
    public void ValidateBrowserRequest_ArrayAndTextLimits_AreCountedAsBunCountsThem()
    {
        string Ids(int count) => "{\"operation\":\"mark-read\",\"messageIds\":[" + string.Join(",", Enumerable.Repeat("\"a\"", count)) + "]}";
        string Sieve(int bytes) => "{\"operation\":\"create-filter\",\"name\":\"n\",\"sieve\":\"" + new string('x', bytes) + "\"}";
        string Name(int units, char unit) => "{\"operation\":\"create-filter\",\"name\":\"" + new string(unit, units) + "\"}";

        Assert.True(InboxFormat.ValidateBrowserRequest(Parse(Ids(200))).IsOk);
        Assert.Equal(
            "inbox browser request.messageIds must be an array of 1 to 200 strings",
            InboxFormat.ValidateBrowserRequest(Parse(Ids(201))).Error
        );
        Assert.True(InboxFormat.ValidateBrowserRequest(Parse(Sieve(65_536))).IsOk);
        Assert.Equal(
            "inbox browser request.sieve must be a string of at most 65536 bytes",
            InboxFormat.ValidateBrowserRequest(Parse(Sieve(65_537))).Error
        );
        Assert.True(InboxFormat.ValidateBrowserRequest(Parse(Name(512, '\u00e9'))).IsOk);
        Assert.Equal(
            "inbox browser request.name must be a non-empty string of at most 1024 bytes",
            InboxFormat.ValidateBrowserRequest(Parse(Name(513, '\u00e9'))).Error
        );
    }

    [Fact]
    public void ValidateBrowserRequest_TwoErrors_ReportsTheOperationBeforeAnyOtherCheck()
    {
        var result = InboxFormat.ValidateBrowserRequest(Parse("""{"operation":"nope","tabId":-1,"bogus":1}"""));

        Assert.StartsWith("inbox browser request.operation must be one of", result.Error, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("a", true)]
    [InlineData("Z9._-x", true)]
    [InlineData("_a", false)]
    [InlineData("-a", false)]
    [InlineData("a b", false)]
    [InlineData("abc\n", false)]
    [InlineData("a\u0661", false)]
    [InlineData("a\uff11", false)]
    public void ValidateProfileName_Shape_GivesTheBunVerdict(string name, bool accepted)
    {
        var result = InboxFormat.ValidateProfileName(Parse(JsonText(name)));

        Assert.Equal(accepted, result.IsOk);
        if (accepted)
            Assert.Equal(name, result.Value);
        else
            Assert.Equal("inbox profile name must use letters, numbers, dots, underscores or hyphens", result.Error);
    }

    [Fact]
    public void ValidateProfileName_LengthOf128AsciiCharacters_IsAccepted()
    {
        Assert.True(InboxFormat.ValidateProfileName(Parse(JsonText(new string('a', 128)))).IsOk);
    }

    [Theory]
    [InlineData(129, 'a', "inbox profile name must be a non-empty string of at most 128 bytes")]
    [InlineData(65, '\u00e9', "inbox profile name must be a non-empty string of at most 128 bytes")]
    [InlineData(64, '\u00e9', "inbox profile name must use letters, numbers, dots, underscores or hyphens")]
    public void ValidateProfileName_LengthCountsUtf8Bytes_BeforeThePatternCheck(int count, char unit, string expected)
    {
        var result = InboxFormat.ValidateProfileName(Parse(JsonText(new string(unit, count))));

        Assert.Equal(expected, result.Error);
    }

    [Theory]
    [InlineData("\"\"")]
    [InlineData("\" \"")]
    [InlineData("5")]
    [InlineData("null")]
    public void ValidateProfileName_EmptyBlankOrNotAString_FailsWithTheBytesText(string json)
    {
        var result = InboxFormat.ValidateProfileName(Parse(json));

        Assert.Equal("inbox profile name must be a non-empty string of at most 128 bytes", result.Error);
    }

    [Theory]
    [InlineData("protonmail")]
    [InlineData("gmail")]
    [InlineData("outlook")]
    public void ValidateProvider_SupportedProvider_IsReturned(string provider)
    {
        var result = InboxFormat.ValidateProvider(Parse(JsonText(provider)));

        Assert.True(result.IsOk, result.Error);
        Assert.Equal(provider, result.Value);
    }

    [Theory]
    [InlineData("\"yahoo\"")]
    [InlineData("\"Gmail\"")]
    [InlineData("null")]
    [InlineData("5")]
    public void ValidateProvider_UnknownValue_FailsWithTheBunText(string json)
    {
        var result = InboxFormat.ValidateProvider(Parse(json));

        Assert.Equal("inbox provider must be one of protonmail, gmail, outlook", result.Error);
    }

    [Fact]
    public void ValidateProvider_Absent_FailsWithTheBunText()
    {
        Assert.Equal("inbox provider must be one of protonmail, gmail, outlook", InboxFormat.ValidateProvider(null).Error);
    }

    [Theory]
    [InlineData(0, true)]
    [InlineData(1, true)]
    [InlineData(524_288, true)]
    [InlineData(524_289, false)]
    public void ValidateAuthCache_AsciiLengthAtAndOverTheLimit_GivesTheBunResult(int length, bool accepted)
    {
        var result = InboxFormat.ValidateAuthCache(Parse(JsonText(new string('a', length))));

        Assert.Equal(accepted, result.IsOk);
        if (!accepted)
            Assert.Equal("inbox OAuth cache must be a string of at most 524288 bytes", result.Error);
    }

    [Fact]
    public void ValidateAuthCache_LimitIsInUtf8BytesNotUtf16Units()
    {
        var at = new string('\u00e9', 262_144);

        var accepted = InboxFormat.ValidateAuthCache(Parse(JsonText(at)));
        var over = InboxFormat.ValidateAuthCache(Parse(JsonText(at + "a")));

        Assert.True(accepted.IsOk, accepted.Error);
        Assert.Equal("inbox OAuth cache must be a string of at most 524288 bytes", over.Error);
    }

    [Fact]
    public void ValidateAuthCache_NotAString_FailsWithTheBunText()
    {
        Assert.Equal("inbox OAuth cache must be a string of at most 524288 bytes", InboxFormat.ValidateAuthCache(Parse("5")).Error);
    }

    [Fact]
    public void ValidateAuthCache_Value_IsHeldAsASecretThatNeverPrints()
    {
        var result = InboxFormat.ValidateAuthCache(Parse(JsonText(CacheValue)));

        Assert.True(result.IsOk, result.Error);
        var held = Assert.IsType<Secret>(result.Value);
        Assert.Equal(CacheValue, held.Reveal());
        Assert.DoesNotContain(CacheValue, held.ToString(), StringComparison.Ordinal);
        Assert.DoesNotContain(CacheValue, result.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public void ValidateCliRequest_CacheSetRecord_DoesNotPrintTheCacheValue()
    {
        var result = InboxFormat.ValidateCliRequest(Parse(CacheSet(CacheValue)));

        Assert.True(result.IsOk, result.Error);
        Assert.DoesNotContain(CacheValue, result.Value.ToString(), StringComparison.Ordinal);
        Assert.DoesNotContain(CacheValue, result.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public void ValidateCliRequest_CacheTooLarge_FailsWithoutTheValueInTheError()
    {
        var cache = "SECRET-" + new string('a', 524_288);

        var result = InboxFormat.ValidateCliRequest(Parse(CacheSet(cache)));

        Assert.Equal("inbox OAuth cache must be a string of at most 524288 bytes", result.Error);
        Assert.DoesNotContain("SECRET-", result.Error, StringComparison.Ordinal);
    }

    [Fact]
    public void ValidateCliRequest_CacheSetAtTheLimit_IsAccepted()
    {
        var result = InboxFormat.ValidateCliRequest(Parse(CacheSet(new string('c', InboxFormat.MaxCacheBytes))));

        Assert.True(result.IsOk, result.Error);
    }

    [Theory]
    [MemberData(nameof(TimeoutRefusals))]
    public void ValidateCliRequest_TimeoutMsOutOfRangeOrNotAnInteger_FailsWithTheBunText(string rawTimeout, string expected)
    {
        var result = InboxFormat.ValidateCliRequest(Parse(Cli($",\"timeoutMs\":{rawTimeout}")));

        Assert.False(result.IsOk);
        Assert.Equal(expected, result.Error);
    }

    [Theory]
    [InlineData("1")]
    [InlineData("1.0")]
    [InlineData("120000")]
    [InlineData("30000.0")]
    public void ValidateCliRequest_TimeoutMsThatIsAnIntegerInRange_IsAccepted(string rawTimeout)
    {
        var result = InboxFormat.ValidateCliRequest(Parse(Cli($",\"timeoutMs\":{rawTimeout}")));

        Assert.True(result.IsOk, result.Error);
    }

    [Theory]
    [InlineData("1", true)]
    [InlineData("1.0", true)]
    [InlineData("1.5", false)]
    [InlineData("2", false)]
    [InlineData("\"1\"", false)]
    public void ValidateCliRequest_ProtocolVersion_AcceptsOnlyTheIntegerOne(string raw, bool accepted)
    {
        var result = InboxFormat.ValidateCliRequest(Parse(Cli($",\"protocolVersion\":{raw}")));

        Assert.Equal(accepted, result.IsOk);
        if (!accepted)
            Assert.Equal("inbox CLI request.protocolVersion must be an integer between 1 and 1", result.Error);
    }

    [Theory]
    [InlineData(127, true)]
    [InlineData(128, true)]
    [InlineData(129, false)]
    public void ValidateCliRequest_RequestIdLengthCountsUtf8Bytes_AtAndOverTheLimit(int length, bool accepted)
    {
        var result = InboxFormat.ValidateCliRequest(Parse(CliWithRequestId(JsonText(new string('r', length)))));

        Assert.Equal(accepted, result.IsOk);
        if (!accepted)
            Assert.Equal(RequestIdError, result.Error);
    }

    [Fact]
    public void ValidateCliRequest_RequestIdOf65TwoByteCharacters_FailsBecauseTheLimitCountsBytes()
    {
        var result = InboxFormat.ValidateCliRequest(Parse(CliWithRequestId(JsonText(new string('\u00e9', 65)))));

        Assert.Equal(RequestIdError, result.Error);
    }

    [Theory]
    [MemberData(nameof(WhitespaceOnlyTexts))]
    public void ValidateCliRequest_RequestIdOfJavaScriptWhitespace_IsRefused(string text)
    {
        var result = InboxFormat.ValidateCliRequest(Parse(CliWithRequestId(JsonText(text))));

        Assert.Equal(RequestIdError, result.Error);
    }

    [Theory]
    [MemberData(nameof(NonWhitespaceTexts))]
    public void ValidateCliRequest_RequestIdOfACharacterThatJavaScriptDoesNotTrim_IsAccepted(string text)
    {
        var result = InboxFormat.ValidateCliRequest(Parse(CliWithRequestId(JsonText(text))));

        Assert.True(result.IsOk, result.Error);
    }

    [Theory]
    [InlineData("""{"type":"cli-inbox-request","requestId":"r","operation":"bogus"}""", "inbox CLI request.operation must be one of profile-get, profile-set, profile-list, cache-get, cache-set, browser")]
    [InlineData("""{"type":"cli-proto-request","requestId":"r","operation":"profile-list"}""", "inbox CLI request.type must be one of cli-inbox-request")]
    [InlineData("""{"type":"cli-inbox-request","requestId":"r","operation":"profile-list","name":"a"}""", "inbox CLI request.name is not supported")]
    [InlineData("""{"type":"cli-inbox-request","requestId":"r","operation":"profile-get"}""", "inbox profile name must be a non-empty string of at most 128 bytes")]
    [InlineData("""{"type":"cli-inbox-request","requestId":"r","operation":"profile-set","name":"a"}""", "inbox profile must be an object")]
    [InlineData("""{"type":"cli-inbox-request","requestId":"r","operation":"cache-get","name":"a"}""", "inbox provider must be one of protonmail, gmail, outlook")]
    [InlineData("""{"type":"cli-inbox-request","requestId":"r","operation":"cache-set","name":"a","provider":"gmail"}""", "inbox OAuth cache must be a string of at most 524288 bytes")]
    [InlineData("""{"type":"cli-inbox-request","requestId":"r","operation":"browser"}""", "inbox browser request must be an object")]
    public void ValidateCliRequest_BranchOfTheBunValidator_GivesTheBunText(string json, string expected)
    {
        var result = InboxFormat.ValidateCliRequest(Parse(json));

        Assert.False(result.IsOk);
        Assert.Equal(expected, result.Error);
    }

    [Fact]
    public void ValidateCliRequest_EachOperationWithItsFields_IsAccepted()
    {
        var accepted = new[]
        {
            Cli(string.Empty),
            """{"type":"cli-inbox-request","requestId":"r","operation":"profile-get","name":"a"}""",
            """{"type":"cli-inbox-request","requestId":"r","operation":"profile-set","name":"a","profile":{"provider":"gmail"}}""",
            """{"type":"cli-inbox-request","requestId":"r","operation":"cache-get","name":"a","provider":"outlook"}""",
            CacheSet(CacheValue),
            """{"type":"cli-inbox-request","requestId":"r","operation":"browser","request":{"operation":"list-folders"},"timeoutMs":1000}""",
        };

        foreach (var json in accepted)
            Assert.True(InboxFormat.ValidateCliRequest(Parse(json)).IsOk, json);
    }

    [Theory]
    [MemberData(nameof(ProfileAcceptances))]
    public void ValidateProfile_SupportedShape_IsAccepted(string json)
    {
        var result = InboxFormat.ValidateProfile(Parse(json));

        Assert.True(result.IsOk, result.Error);
    }

    [Theory]
    [MemberData(nameof(ProfileRefusals))]
    public void ValidateProfile_BranchOfTheBunValidator_GivesTheBunText(string json, string expected)
    {
        var result = InboxFormat.ValidateProfile(Parse(json));

        Assert.False(result.IsOk);
        Assert.Equal(expected, result.Error);
    }

    [Fact]
    public void Constants_InboxLimits_HaveTheBunValues()
    {
        Assert.Equal(200, InboxFormat.MaxPageSize);
        Assert.Equal(200, InboxFormat.MaxMessageIds);
        Assert.Equal(524_288, InboxFormat.MaxCacheBytes);
        Assert.Equal(120_000, InboxFormat.MaxTimeoutMs);
        Assert.Equal(30_000, InboxFormat.DefaultTimeoutMs);
    }

    [Fact]
    public void ValidateFrame_ResultCombinations_GiveTheBunTexts()
    {
        string Frame(string members) =>
            $$"""{"type":"inbox-browser-result","sessionId":"s","protocolVersion":1,"token":"t","requestId":"r",{{members}}}""";
        InboxFormatCase[] cases =
        [
            new(Frame("\"ok\":1"), "inbox result.ok must be a boolean"),
            new(Frame("\"ok\":true,\"error\":\"e\",\"data\":{}"), "successful inbox result must not contain an error"),
            new(Frame("\"ok\":false,\"data\":{},\"error\":\"e\""), "failed inbox result must not contain data"),
            new(Frame("\"ok\":false"), "inbox result.error must be a non-empty string"),
            new(Frame("\"ok\":false,\"error\":\"" + new string('e', 2049) + "\""), "inbox result.error exceeds 2048 characters"),
            new(Frame("\"ok\":true,\"data\":{},\"extra\":1"), "unknown inbox result field"),
            new(Frame("\"ok\":true"), "inbox browser response must be an object"),
        ];

        foreach (var (json, expected) in cases)
            Assert.Equal(expected, InboxFormat.ValidateFrame("inbox-browser-result", Encoding.UTF8.GetBytes(json), "chat frame").Error);
    }

    [Fact]
    public void ValidateFrame_RequestWithALongRequestId_FailsWithTheInboxText()
    {
        var json =
            """{"type":"inbox-browser-request","sessionId":"s","protocolVersion":1,"requestId":"""
            + $"\"{new string('r', 129)}\""
            + ""","request":{"operation":"list-folders"}}""";

        var result = InboxFormat.ValidateFrame("inbox-browser-request", Encoding.UTF8.GetBytes(json), "chat frame");

        Assert.Equal("inbox requestId exceeds 128 characters", result.Error);
    }

    [Fact]
    public void ValidateFrame_FailedResult_ReturnsOkFalseWithTheRequestId()
    {
        var json = """{"type":"inbox-browser-result","sessionId":"s","protocolVersion":1,"token":"t","requestId":"req-2","ok":false,"error":"boom"}""";

        var result = InboxFormat.ValidateFrame("inbox-browser-result", Encoding.UTF8.GetBytes(json), "chat frame");

        Assert.True(result.IsOk, result.Error);
        Assert.Equal("req-2", result.Value.RequestId);
        Assert.False(result.Value.Ok);
    }

    [Fact]
    public void ValidateBrowserResponse_Garbage_ReturnsAFailureAndNeverThrows()
    {
        foreach (var text in new[] { string.Empty, "{", "[1,", "{\"messages\":[", "nul", "{\"messages\":[{\"id\":\"\\ud8" })
        {
            var exception = Record.Exception(() => Assert.False(InboxFormat.ValidateBrowserResponse(Encoding.UTF8.GetBytes(text)).IsOk));

            Assert.Null(exception);
        }
    }

    private sealed record InboxFormatCase(string Json, string Expected);
}
