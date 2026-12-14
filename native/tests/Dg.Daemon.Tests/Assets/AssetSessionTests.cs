using Dg.Core.Credentials;
using Dg.Daemon.Tests.Rig;

namespace Dg.Daemon.Tests.Assets;

public sealed class AssetSessionTests
{
    [Fact]
    public void ToString_OfASessionRecord_DoesNotContainTheToken()
    {
        const string token = "tok-9f3a7c21-secret-value";
        var session = new AssetSession("session-1", new Secret(token));

        var text = session.ToString();

        Assert.DoesNotContain(token, text, StringComparison.Ordinal);
        Assert.Contains("session-1", text, StringComparison.Ordinal);
    }
}
