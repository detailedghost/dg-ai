using System.Security.Cryptography;
using System.Text;
using Dg.Phone.Direct;

namespace Dg.Phone.Tests.Direct;

public sealed class LinkBindingTests
{
    private static readonly string ClientPub = new('1', 64);
    private static readonly string ServerPub = new('2', 64);
    private static readonly string ClientFp = new('3', 64);
    private static readonly string ServerFp = new('4', 64);
    private static readonly string Sid = new('5', 32);

    private static string AsClient(string own, string peer, string ownFp, string peerFp, string sid) =>
        LinkBinding.PathFor(LinkRole.Client, new LinkIdentity(own, peer, sid), ownFp, peerFp);

    [Fact]
    public void PathFor_BothSides_IsTheDocumentedHash()
    {
        byte[] input =
        [
            .. Encoding.ASCII.GetBytes("dg-direct-link/v1"),
            0,
            .. Convert.FromHexString(ClientPub + ServerPub + ClientFp + ServerFp + Sid),
        ];
        var expected = $"/{Convert.ToHexStringLower(SHA256.HashData(input))}";

        Assert.Equal(expected, AsClient(ClientPub, ServerPub, ClientFp, ServerFp, Sid));
        Assert.Equal(
            expected,
            LinkBinding.PathFor(LinkRole.Server, new LinkIdentity(ServerPub, ClientPub, Sid), ServerFp, ClientFp)
        );
    }

    [Fact]
    public void PathFor_AnyFieldChanges_IsAnotherPath()
    {
        var other = new string('9', 64);
        string[] paths =
        [
            AsClient(ClientPub, ServerPub, ClientFp, ServerFp, Sid),
            AsClient(other, ServerPub, ClientFp, ServerFp, Sid),
            AsClient(ClientPub, other, ClientFp, ServerFp, Sid),
            AsClient(ClientPub, ServerPub, other, ServerFp, Sid),
            AsClient(ClientPub, ServerPub, ClientFp, other, Sid),
            AsClient(ClientPub, ServerPub, ClientFp, ServerFp, new string('9', 32)),
            AsClient(ServerPub, ClientPub, ServerFp, ClientFp, Sid),
        ];

        Assert.Equal(paths.Length, paths.Distinct().Count());
    }

    [Theory]
    [InlineData("11")]
    [InlineData("")]
    public void PathFor_KeyOfAnotherLength_IsRefused(string pub) =>
        Assert.Throws<ArgumentException>(() => AsClient(pub, ServerPub, ClientFp, ServerFp, Sid));
}
