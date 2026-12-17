using System.Text.RegularExpressions;
using Dg.Daemon.DgDb;

namespace Dg.Daemon.Tests.DgDb;

public sealed partial class PqIdentityTests
{
    private const string Prefix = "AGE-SECRET-KEY-PQ-" + "1";
    private const string Body = "Q2345678ACDEFGHJKLMNPRSTUVWXYZ0";
    private const string Alphabet = "Qq1BIO0-_ \n\r ٠ＡAZ9";

    [GeneratedRegex("^AGE-SECRET-KEY-PQ-1[02-9AC-HJ-NP-Z]{20,}\\z", RegexOptions.CultureInvariant)]
    private static partial Regex Meaning();

    public static TheoryData<string> Samples()
    {
        var data = new TheoryData<string>
        {
            "",
            "AGE-SECRET-KEY-PQ-",
            Prefix,
            Prefix + Body,
            Prefix + Body[..19],
            Prefix + Body[..20],
            Prefix + Body + "\n",
            " " + Prefix + Body,
            "age-secret-key-pq-1" + Body,
            "AGE-SECRET-KEY-" + "1" + Body,
            "AGE-PLUGIN-YUBIKEY-" + "1" + Body,
            Prefix + new string('Z', 4000),
        };
        for (var i = 0; i < Body.Length; i++)
        {
            foreach (var c in Alphabet)
                data.Add(Prefix + Body.Remove(i, 1).Insert(i, c.ToString()));
        }
        foreach (var c in Alphabet)
            data.Add(Prefix + Body + c);
        return data;
    }

    [Theory]
    [MemberData(nameof(Samples))]
    public void Is_AnyInput_AgreesWithTheMeaningOfTheRegularExpression(string line) =>
        Assert.Equal(Meaning().IsMatch(line), PqIdentity.Is(line));

    [Fact]
    public void Is_BareBody_IsAcceptedAtExactlyTwentyCharacters()
    {
        Assert.True(PqIdentity.Is(Prefix + new string('Q', 20)));
        Assert.False(PqIdentity.Is(Prefix + new string('Q', 19)));
    }

    [Fact]
    public void Is_ExcludedLetters_AreRefused()
    {
        foreach (var excluded in "1BIO")
            Assert.False(PqIdentity.Is(Prefix + new string('Q', 20) + excluded));
    }
}
