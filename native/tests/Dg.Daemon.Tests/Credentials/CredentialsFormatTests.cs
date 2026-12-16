using System.Text;
using Dg.Core.Json;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Tests.Credentials;

public sealed class CredentialsFormatTests
{
    private const string RequestPath = "credentials CLI request";
    private const string NameRule =
        "credential name must be 1 to 128 letters, digits, dots, underscores, slashes or hyphens, starting with a letter or digit";
    private const string PrefixRule =
        "credential grant prefix must be 1 to 64 letters, digits, dots, underscores or hyphens, starting with a letter or digit";
    private const string ValueRule = "credential value must be a non-empty string of at most 65536 bytes";
    private const string SevenFields = "['demo','skill','https://example.org/demo.git','commit','0123','aa','aa']";
    private const string ExecBody = "{'bindings':[{'name':'Db/Pg1','env':'PGPASSWORD'}],'argv':['/bin/true'],'cwd':'/tmp','env':{'LANG':'C'}}";

    private static readonly string[] Operations =
    [
        "set", "get", "list", "delete", "grant", "revoke", "grant-list", "exec", "intake", "approval-sign", "approval-verify",
    ];

    private static JsValue Json(string text) => JsJson.Parse(Encoding.UTF8.GetBytes(text));

    private static string Q(string text) => text.Replace('\'', '"');

    private static string Request(string operation, string members = "") =>
        Q($"{{'type':'cli-credentials-request','requestId':'r1','operation':'{operation}'{(members.Length == 0 ? "" : "," + members)}}}");

    private static string Exec(string bindings, string argv, string cwd, string env, string extra = "") =>
        Request("exec", Q($"'exec':{{'bindings':{bindings},'argv':{argv},'cwd':'{cwd}','env':{env}{extra}}}"));

    private static WireResult<CredentialsCliRequest> Validate(string json) => CredentialsFormat.ValidateCliRequest(Json(json));

    public static TheoryData<string, string> ValidRequests => new()
    {
        { "set", Request("set", Q("'name':'Consumer/Example','value':'fixture-value','meta':{'provider':'example'}")) },
        { "get", Request("get", Q("'name':'consumer/example'")) },
        { "list", Request("list") },
        { "delete", Request("delete", Q("'name':'consumer/example'")) },
        { "grant", Request("grant", Q("'prefix':'My-Service'")) },
        { "revoke", Request("revoke", Q("'prefix':'my-service'")) },
        { "grant-list", Request("grant-list") },
        { "exec", Request("exec", Q("'exec':" + ExecBody)) },
        { "intake", Request("intake", Q("'name':'db/pg1','meta':{'engine':'postgresql'}")) },
        { "approval-sign", Request("approval-sign", Q("'purpose':'approval','fields':" + SevenFields)) },
        { "approval-verify", Request("approval-verify", Q("'purpose':'statcache','fields':['tree','1700000000000','digest'],'mac':'" + new string('a', 64) + "'")) },
        { "get with a grant", Request("get", Q("'name':'a/x','grant':{'prefix':'A','token':'grant-token'},'protocolVersion':1")) },
    };

    [Theory]
    [MemberData(nameof(ValidRequests))]
    public void ValidateCliRequest_ValidRequest_IsAccepted(string label, string json)
    {
        var result = Validate(json);

        Assert.True(result.IsOk, $"{label}: {result.Error}");
        Assert.Equal("r1", result.Value.RequestId);
        Assert.Equal(label.Split(' ')[0], result.Value.Operation);
    }

    [Fact]
    public void ValidateCliRequest_NameAndPrefix_AreFoldedToLowerCase()
    {
        var set = Validate(Request("set", Q("'name':'Consumer/Example','value':'v','meta':{}")));
        var grant = Validate(Request("grant", Q("'prefix':'My-Service'")));
        var exec = Validate(Request("exec", Q("'exec':" + ExecBody)));

        Assert.Equal("consumer/example", set.Value.Name);
        Assert.Equal("my-service", grant.Value.Prefix);
        Assert.Equal("db/pg1", exec.Value.Exec!.Bindings[0].Name);
    }

    public static TheoryData<string, string, string> InvalidRequests => new()
    {
        { "stray key", Request("list", Q("'name':'a/b'")), $"{RequestPath}.name is not supported" },
        { "key of another operation", Request("get", Q("'name':'a/b','value':'v'")), $"{RequestPath}.value is not supported" },
        { "empty request id", Q("{'type':'cli-credentials-request','requestId':' ','operation':'list'}"), $"{RequestPath}.requestId must be a non-empty string of at most 128 bytes" },
        { "long request id", Q("{'type':'cli-credentials-request','requestId':'" + new string('r', 129) + "','operation':'list'}"), $"{RequestPath}.requestId must be a non-empty string of at most 128 bytes" },
        { "protocol version 2", Request("list", Q("'protocolVersion':2")), $"{RequestPath}.protocolVersion must be 1" },
        { "bad name", Request("get", Q("'name':'bad name'")), NameRule },
        { "numeric name", Request("get", Q("'name':5")), NameRule },
        { "name over 128", Request("get", Q("'name':'" + new string('a', 129) + "'")), NameRule },
        { "bad prefix", Request("grant", Q("'prefix':'a/b'")), PrefixRule },
        { "empty value", Request("set", Q("'name':'a/b','value':'','meta':{}")), ValueRule },
        { "value over the cap", Request("set", Q("'name':'a/b','value':'" + new string('x', 65_537) + "','meta':{}")), ValueRule },
        { "secret-like meta key", Request("set", Q("'name':'a/b','value':'v','meta':{'apiToken':'x'}")), "credential meta.apiToken looks secret; store secrets only as the credential value" },
        { "fillSites on intake", Request("intake", Q("'name':'a/b','meta':{'fillSites':'example.org'}")), $"{RequestPath}.meta.fillSites is set only with credentials set, by the person who stores the value" },
        { "grant with extra member", Request("get", Q("'name':'a/b','grant':{'prefix':'a','token':'t','extra':1}")), $"{RequestPath}.grant.extra is not supported" },
        { "grant token empty", Request("get", Q("'name':'a/b','grant':{'prefix':'a','token':''}")), $"{RequestPath}.grant.token must be a string of at most 128 bytes" },
        { "grant token over 128 bytes", Request("get", Q("'name':'a/b','grant':{'prefix':'a','token':'" + new string('t', 129) + "'}")), $"{RequestPath}.grant.token must be a string of at most 128 bytes" },
        { "exec with no bindings", Exec("[]", "['/bin/true']", "/tmp", "{}"), $"{RequestPath}.exec.bindings must hold 1 to 16 entries" },
        { "exec binding env name", Exec("[{'name':'a/b','env':'1BAD'}]", "['/bin/true']", "/tmp", "{}"), $"{RequestPath}.exec.bindings[].env must be an environment variable name" },
        { "exec relative cwd", Exec("[{'name':'a/b','env':'K'}]", "['/bin/true']", "tmp", "{}"), $"{RequestPath}.exec.cwd must be an absolute path" },
        { "exec env value", Exec("[{'name':'a/b','env':'K'}]", "['/bin/true']", "/tmp", "{'A':1}"), $"{RequestPath}.exec.env must map names to strings" },
        { "exec empty argv", Exec("[{'name':'a/b','env':'K'}]", "[]", "/tmp", "{}"), $"{RequestPath}.exec.argv must hold 1 to 256 arguments" },
        { "exec stray key", Exec("[{'name':'a/b','env':'K'}]", "['x']", "/tmp", "{}", ",'shell':true"), $"{RequestPath}.exec.shell is not supported" },
        { "approval field count", Request("approval-sign", Q("'purpose':'approval','fields':['a','b']")), $"{RequestPath}.fields must hold exactly 7 strings for approval" },
        { "approval NUL byte", Request("approval-sign", Q("'purpose':'statcache','fields':['a','b\\u0000c','d']")), $"{RequestPath}.fields must hold strings with no NUL byte and at most 8192 bytes each" },
        { "approval mac", Request("approval-verify", Q("'purpose':'statcache','fields':['a','b','c'],'mac':'ABC'")), $"{RequestPath}.mac must be 64 lowercase hex characters" },
    };

    [Theory]
    [MemberData(nameof(InvalidRequests))]
    public void ValidateCliRequest_InvalidRequest_FailsWithTheBunTextAndNeverThrows(string label, string json, string error)
    {
        var result = Validate(json);

        Assert.False(result.IsOk, label);
        Assert.Equal(error, result.Error);
    }

    [Fact]
    public void ValidateCliRequest_UnknownOperationAndWrongType_FailWithTheOneOfText()
    {
        var operation = Validate(Request("frobnicate"));
        var type = Validate("""{"type":"other","requestId":"r1","operation":"list"}""");
        var notObject = CredentialsFormat.ValidateCliRequest(Json("[]"));

        Assert.Equal(WireAssert.RequireOneOf(Json("\"frobnicate\""), $"{RequestPath}.operation", Operations).Error, operation.Error);
        Assert.Equal(WireAssert.RequireOneOf(Json("\"other\""), $"{RequestPath}.type", ["cli-credentials-request"]).Error, type.Error);
        Assert.Equal($"{RequestPath} must be an object", notObject.Error);
    }

    [Fact]
    public void ValidateCliRequest_FailureText_NeverEchoesTheValue()
    {
        const string secret = "fixture-rejected-credential-a91d07";

        var result = Validate(Request("set", Q("'name':'a/b','value':'" + secret + "','meta':{'apiToken':'" + secret + "'}")));

        Assert.False(result.IsOk);
        Assert.DoesNotContain(secret, result.Error, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("a", true)]
    [InlineData("a0._-", true)]
    [InlineData("Upper", true)]
    [InlineData("", false)]
    [InlineData("-a", false)]
    [InlineData("a/b", false)]
    [InlineData("a b", false)]
    public void ValidateGrantPrefix_Text_FollowsThePrefixPattern(string prefix, bool valid)
    {
        var result = CredentialsFormat.ValidateGrantPrefix(Json($"\"{prefix}\""));

        Assert.Equal(valid, result.IsOk);
        Assert.Equal(valid ? prefix.ToLowerInvariant() : PrefixRule, valid ? result.Value : result.Error);
    }

    [Fact]
    public void ValidateGrantPrefix_LongestPrefix_IsSixtyFourCharacters()
    {
        Assert.True(CredentialsFormat.ValidateGrantPrefix(Json($"\"{new string('a', 64)}\"")).IsOk);
        Assert.False(CredentialsFormat.ValidateGrantPrefix(Json($"\"{new string('a', 65)}\"")).IsOk);
    }

    [Theory]
    [InlineData("a/x", "a", true)]
    [InlineData("A/x", "a", true)]
    [InlineData("a/x", "A", true)]
    [InlineData("ab/x", "a", false)]
    [InlineData("a", "a", false)]
    [InlineData("b/a/x", "a", false)]
    [InlineData("pw/live.com/owa", "pw", true)]
    public void NameInPrefix_NameAndPrefix_RequiresTheSlashBoundaryIgnoringCase(string name, string prefix, bool inside) =>
        Assert.Equal(inside, CredentialsFormat.NameInPrefix(name, prefix));

    [Theory]
    [InlineData("pw", true)]
    [InlineData("extension", true)]
    [InlineData("phone-friend", true)]
    [InlineData("phone-vault", true)]
    [InlineData("db", true)]
    [InlineData("dg", true)]
    [InlineData("DG", true)]
    [InlineData("my-service", false)]
    public void IsReservedPrefix_Prefix_MatchesTheDgOwnedList(string prefix, bool reserved) =>
        Assert.Equal(reserved, CredentialsFormat.IsReservedPrefix(prefix));

    [Theory]
    [InlineData("LD_PRELOAD", true)]
    [InlineData("ld_library_path", true)]
    [InlineData("PATH", true)]
    [InlineData("HOME", true)]
    [InlineData("NODE_OPTIONS", true)]
    [InlineData("GIT_SSH_COMMAND", true)]
    [InlineData("NPM_CONFIG_REGISTRY", true)]
    [InlineData("PGPASSWORD", false)]
    [InlineData("API_KEY", false)]
    public void IsInjectionEnvName_Name_MatchesTheLoaderAndToolPathList(string name, bool injection) =>
        Assert.Equal(injection, CredentialsFormat.IsInjectionEnvName(name));

    [Fact]
    public void Constants_MatchTheBunValues()
    {
        Assert.Equal("pw", CredentialsFormat.SealedPrefix);
        Assert.Equal("dg/plugin-approval-key", CredentialsFormat.ApprovalKeyCredential);
        Assert.Equal("/secret", CredentialsFormat.SecretPagePath);
        Assert.Equal("/secret-intake", CredentialsFormat.SecretIntakePath);
        Assert.Equal("code", CredentialsFormat.SecretCodeKey);
        Assert.Equal("X-Dg-Secret-Code", CredentialsFormat.SecretCodeHeader);
        Assert.Equal(65_536, CredentialsFormat.MaxValueBytes);
    }
}
