using Dg.Daemon.Host;
using System.Text;

namespace Dg.Daemon.Tests.Host;

public sealed class DaemonRequestTests
{
    private const string BearerValue = "Bearer s3cr3t-token-value";
    private const string BodyText = "body-marker-payload";

    private static DaemonRequest Sample() =>
        new(
            "POST",
            "/sessions",
            new Dictionary<string, string> { ["Authorization"] = BearerValue, ["Host"] = "127.0.0.1:1" },
            Encoding.UTF8.GetBytes(BodyText)
        );

    [Fact]
    public void ToString_RequestWithAuthorizationHeader_OmitsHeaderValue()
    {
        var text = Sample().ToString();

        Assert.DoesNotContain(BearerValue, text, StringComparison.Ordinal);
        Assert.DoesNotContain("s3cr3t", text, StringComparison.Ordinal);
    }

    [Fact]
    public void ToString_RequestWithBody_OmitsBodyBytes()
    {
        var text = Sample().ToString();

        Assert.DoesNotContain(BodyText, text, StringComparison.Ordinal);
        Assert.DoesNotContain(Convert.ToBase64String(Encoding.UTF8.GetBytes(BodyText)), text, StringComparison.Ordinal);
    }

    [Fact]
    public void ToString_Request_StillNamesMethodAndPath()
    {
        var text = Sample().ToString();

        Assert.Contains("POST", text, StringComparison.Ordinal);
        Assert.Contains("/sessions", text, StringComparison.Ordinal);
    }
}
