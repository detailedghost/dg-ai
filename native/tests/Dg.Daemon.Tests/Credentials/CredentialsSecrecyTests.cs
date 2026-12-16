using System.Text;
using Dg.Core.Credentials;
using Dg.Core.Json;
using Dg.Daemon.Credentials;
using Dg.Daemon.Store;
using Dg.Daemon.Wire;
using Microsoft.Data.Sqlite;

namespace Dg.Daemon.Tests.Credentials;

public sealed class CredentialsSecrecyTests : IDisposable
{
    private const string Marker = "secret-marker-7d41c9e2";

    public void Dispose() => SqliteConnection.ClearAllPools();

    private static JsValue Json(string text) => JsJson.Parse(Encoding.UTF8.GetBytes(text));

    private static void AssertClean(object subject) =>
        Assert.DoesNotContain(Marker, subject.ToString(), StringComparison.Ordinal);

    [Fact]
    public void ToString_SetRequestFromTheValidator_PrintsNoValue()
    {
        var result = CredentialsFormat.ValidateCliRequest(
            Json($$$"""{"type":"cli-credentials-request","requestId":"r1","operation":"set","name":"a/b","value":"{{{Marker}}}","meta":{}}""")
        );

        Assert.True(result.IsOk, result.Error);
        AssertClean(result.Value);
        AssertClean(result);
    }

    [Fact]
    public void ToString_GrantRequestFromTheValidator_PrintsNoToken()
    {
        var result = CredentialsFormat.ValidateCliRequest(
            Json($$$"""{"type":"cli-credentials-request","requestId":"r1","operation":"get","name":"a/b","grant":{"prefix":"a","token":"{{{Marker}}}"}}""")
        );

        Assert.True(result.IsOk, result.Error);
        AssertClean(result.Value);
    }

    [Fact]
    public void ToString_ExecRequestFromTheValidator_PrintsNoEnvironmentValue()
    {
        var result = CredentialsFormat.ValidateCliRequest(
            Json($$$$"""{"type":"cli-credentials-request","requestId":"r1","operation":"exec","exec":{"bindings":[{"name":"a/b","env":"K"}],"argv":["/bin/true","{{{{Marker}}}}"],"cwd":"/tmp","env":{"CALLER":"{{{{Marker}}}}"}}}""")
        );

        Assert.True(result.IsOk, result.Error);
        AssertClean(result.Value);
    }

    [Fact]
    public void ToString_StoreEffectsAndResults_PrintNoValueTokenOrMac()
    {
        using var rig = CredentialsRig.Open();
        var at = TestStates.Epoch;
        var effects = new ICredentialsEffect[]
        {
            new SetCredential("a/b", new Secret(Marker), CredentialsRig.EmptyMeta, at),
            new GetCredential("a/b"),
            new VerifyGrant("svc", new Secret(Marker), at),
            new InspectGrant("svc", new Secret(Marker)),
        };
        rig.Set("a/b", Marker);
        var token = rig.CreateGrant("svc");
        var record = rig.Get("a/b")!;
        var results = new object[]
        {
            record,
            new CredentialRead("a/b", record),
            new GrantCreated("svc", token),
            new GrantCreated("svc", new Secret(Marker)),
            new GrantVerified(true),
            new CredentialsListed(rig.List()),
            new GrantsListed(rig.Grants()),
        };

        foreach (var subject in effects.Cast<object>().Concat(results))
            AssertClean(subject);
        Assert.DoesNotContain(token.Reveal(), new GrantCreated("svc", token).ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public void ToString_ApprovalEffectsAndResults_PrintNoKeyOrMac()
    {
        var signed = new ApprovalSigned(new Secret(Marker));

        AssertClean(signed);
        AssertClean(new SignApproval("approval", [Marker], TestStates.Epoch));
        AssertClean(new VerifyApproval("approval", [Marker], new Secret(Marker)));
    }

    [Fact]
    public void ChildFamily_Records_PrintNoOutputOrEnvironment()
    {
        var bytes = Encoding.UTF8.GetBytes(Marker);

        AssertClean(new ChildOutput("child-1", ChildStream.Stdout, bytes));
        AssertClean(new ChildExited("child-1", 0));
        AssertClean(new AckChildOutput("child-1"));
        AssertClean(new PendingExec("request-1", 7, "child-1"));
    }

    [Fact]
    public void PwExtRecords_PrintNoValue()
    {
        var value = new Secret(Marker);

        AssertClean(new PwExtStoreRequested(7, "session-1", "r1", "example.org", "login", value, Json("{}")));
        AssertClean(new PwExtReadRequested(7, "session-1", "r1", "example.org", "pw/example.org/login", false));
        AssertClean(new PwExtWait(1, 7, "session-1", "r1", "example.org", "pw/example.org/login", false, true));
        AssertClean(new PwExtCredentialValueFrame { SessionId = "session-1", RequestId = "r1", Ok = true, Value = value });
    }
}
