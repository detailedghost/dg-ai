using System.Security.Cryptography;
using System.Text;
using Dg.Daemon.Credentials;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Tests.Credentials;

public sealed class ApprovalSignerTests
{
    private const string KeyHex = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

    private static readonly string[] ApprovalFields =
        ["demo", "skill", "https://example.org/demo.git", "commit", "0123", "aa", "aa"];

    private static readonly string[] StatcacheFields = ["tree", "1700000000000", "digest"];

    private static byte[] Key => Convert.FromHexString(KeyHex);

    [Fact]
    public void Mac_ApprovalFields_EqualsTheBunMac()
    {
        var mac = ApprovalSigner.Mac(Key, "approval", ApprovalFields);

        Assert.Equal("ef1420b55fac8f41d0d6feda7f155ce1095908b270ac545873844e2b1705b2a0", mac);
    }

    [Fact]
    public void Mac_StatcacheFields_EqualsTheBunMac()
    {
        var mac = ApprovalSigner.Mac(Key, "statcache", StatcacheFields);

        Assert.Equal("4e09bf3858572a39fbd565115e2e58912b2f937dcf5b5515cd00d178c1b04a93", mac);
    }

    [Theory]
    [InlineData("approval", "dg-plugin-approval-v1")]
    [InlineData("statcache", "dg-plugin-statcache-v1")]
    public void Mac_Purpose_IsTheHmacOfTheDomainAndTheFieldsJoinedWithNul(string purpose, string domain)
    {
        var fields = purpose == "approval" ? ApprovalFields : StatcacheFields;
        var message = Encoding.UTF8.GetBytes(string.Join('\0', [domain, .. fields]));

        var expected = Convert.ToHexStringLower(HMACSHA256.HashData(Key, message));

        Assert.Equal(expected, ApprovalSigner.Mac(Key, purpose, fields));
    }

    [Fact]
    public void Mac_PurposeDomain_SeparatesTheTwoPurposes()
    {
        var fields = new[] { "a", "b", "c" };

        Assert.NotEqual(ApprovalSigner.Mac(Key, "approval", fields), ApprovalSigner.Mac(Key, "statcache", fields));
    }

    [Fact]
    public void Mac_FieldBoundaries_AreNotAmbiguous()
    {
        Assert.NotEqual(
            ApprovalSigner.Mac(Key, "statcache", ["ab", "c", "d"]),
            ApprovalSigner.Mac(Key, "statcache", ["a", "bc", "d"])
        );
    }

    [Fact]
    public void Verify_TheSignedMac_IsAccepted()
    {
        var mac = ApprovalSigner.Mac(Key, "approval", ApprovalFields);

        Assert.True(ApprovalSigner.Verify(Key, "approval", ApprovalFields, mac));
    }

    [Fact]
    public void Verify_ChangedField_IsRefused()
    {
        var mac = ApprovalSigner.Mac(Key, "approval", ApprovalFields);
        var changed = ApprovalFields.ToArray();
        changed[0] = "x";

        Assert.False(ApprovalSigner.Verify(Key, "approval", changed, mac));
    }

    [Theory]
    [InlineData("")]
    [InlineData("abc")]
    [InlineData("EF1420B55FAC8F41D0D6FEDA7F155CE1095908B270AC545873844E2B1705B2A0")]
    [InlineData("zz1420b55fac8f41d0d6feda7f155ce1095908b270ac545873844e2b1705b2a0")]
    public void Verify_ClaimThatIsNotLowerCaseHexOf64_IsRefusedWithoutThrowing(string claimed) =>
        Assert.False(ApprovalSigner.Verify(Key, "approval", ApprovalFields, claimed));

    [Theory]
    [InlineData("00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff", true)]
    [InlineData("00112233445566778899AABBCCDDEEFF00112233445566778899AABBCCDDEEFF", false)]
    [InlineData("0011", false)]
    [InlineData("", false)]
    public void IsKey_Text_MatchesTheSixtyFourLowerCaseHexPattern(string text, bool valid) =>
        Assert.Equal(valid, ApprovalSigner.IsKey(text));

    [Theory]
    [InlineData("approval", 7)]
    [InlineData("statcache", 3)]
    public void ApprovalFieldCount_Purpose_IsTheBunCount(string purpose, int count) =>
        Assert.Equal(count, CredentialsFormat.ApprovalFieldCount(purpose));
}
