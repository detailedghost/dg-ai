using System.Diagnostics;
using System.Text;
using Dg.Core.Credentials;
using Dg.Core.Json;
using Dg.Daemon.DgDb;

namespace Dg.Daemon.Tests.DgDb;

public sealed class AgeUnwrapperTests
{
    private const string Alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    private const string Invalid = "age decrypt failed: the age data is not valid";
    private const string NoMatch = "age decrypt failed: the age identity does not match any recipient";
    private const string BadIdentity = "age decrypt failed: the age identity is not valid";

    private static readonly JsValue Age = AgeTestKit.Identity.At("age");

    private static readonly DekUnwrap Dek = new(new AgeUnwrapper());

    private static Secret IdentityFor(AgeVector vector) => new(AgeVectors.IdentityFor(vector));

    private static Secret SeedIdentity(string letter) => new(AgeVectors.IdentityLine(AgeVectors.Seed(letter)));

    private static string TextOf(Action action) => Assert.Throws<AgeException>(action).Message;

    public static TheoryData<string> VectorNames() => AgeVectors.Names();

    [Theory]
    [MemberData(nameof(VectorNames))]
    public void Unwrap_Vector_GivesTheResultOfTheFixtureThroughDekUnwrap(string name)
    {
        var vector = AgeVectors.Get(name);

        if (vector.Error is not null)
        {
            Assert.Equal(AgeVectors.Texts[vector.Error], TextOf(() => Dek.Unwrap(vector.File, IdentityFor(vector))));
        }
        else if (vector.DekError is not null)
        {
            Assert.Equal(Age.Text(vector.DekError), TextOf(() => Dek.Unwrap(vector.File, IdentityFor(vector))));
        }
        else
        {
            using var dek = Dek.Unwrap(vector.File, IdentityFor(vector));
            Assert.Equal(vector.Plain, dek.Bytes.ToArray());
        }
    }

    [Theory]
    [InlineData("plain-31")]
    [InlineData("plain-33")]
    public void Unwrap_PlaintextOfAnotherLengthUpTo4096_ReturnsItAndLeavesTheLengthCheckToDekUnwrap(string name)
    {
        var vector = AgeVectors.Get(name);

        var plain = new AgeUnwrapper().Unwrap(vector.File, IdentityFor(vector));

        Assert.Equal(vector.Plain, plain);
    }

    [Fact]
    public void Unwrap_PlaintextOf4097Bytes_GivesTheWrongLengthTextWithoutDecryptingIt()
    {
        var vector = AgeVectors.Get("plain-4097");
        var damaged = vector.File.ToArray();
        damaged[^1] ^= 0xff;

        Assert.Equal(Age.Text("wrongLength"), TextOf(() => new AgeUnwrapper().Unwrap(vector.File, IdentityFor(vector))));
        Assert.Equal(Age.Text("wrongLength"), TextOf(() => new AgeUnwrapper().Unwrap(damaged, IdentityFor(vector))));
    }

    [Theory]
    [InlineData("bad-pq-after-match")]
    [InlineData("age-second")]
    [InlineData("typage-second")]
    [InlineData("unknown-first")]
    public void Unwrap_MatchingStanzaAfterOtherStanzas_OpensAndStopsAtTheFirstMatch(string name)
    {
        var vector = AgeVectors.Get(name);

        using var dek = Dek.Unwrap(vector.File, IdentityFor(vector));

        Assert.Equal(AgeVectors.TestOnlyKey, dek.Bytes.ToArray());
    }

    [Theory]
    [InlineData("age-one")]
    [InlineData("age-second")]
    [InlineData("typage-one")]
    [InlineData("typage-second")]
    public void KeyId_OfAnOpenedVector_EqualsTheIdOfTheKeyIdsRule(string name)
    {
        var vector = AgeVectors.Get(name);
        var rule = AgeTestKit.Identity.List("keyIds").Single(row => row.Text("testOnlyDekHex") == Convert.ToHexStringLower(AgeVectors.TestOnlyKey));

        using var dek = Dek.Unwrap(vector.File, IdentityFor(vector));

        Assert.Equal(rule.Text("id"), dek.KeyId);
    }

    [Fact]
    public void Unwrap_IdentityOfAnotherSeed_GivesNoMatchForOneAndTwoRecipientFiles()
    {
        foreach (var name in new[] { "typage-one", "age-second" })
        {
            var vector = AgeVectors.Get(name);
            Assert.Equal(NoMatch, TextOf(() => Dek.Unwrap(vector.File, SeedIdentity("c"))));
        }
    }

    [Fact]
    public void Unwrap_LowerCaseIdentityLine_GivesTheBadIdentityText()
    {
        var vector = AgeVectors.Get("typage-one");
        var lower = AgeVectors.IdentityFor(vector).ToLowerInvariant();

        Assert.Equal(BadIdentity, TextOf(() => Dek.Unwrap(vector.File, new Secret(lower))));
    }

    [Theory]
    [InlineData("")]
    [InlineData("not an identity")]
    [InlineData("AGE-SECRET-KEY-1QQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQ")]
    [InlineData("AGE-SECRET-KEY-PQ-1QQQQQQQQQQQQQQQQQQQQ")]
    public void Unwrap_LineThatIsNoPostQuantumIdentity_GivesTheBadIdentityText(string line)
    {
        var vector = AgeVectors.Get("typage-one");

        Assert.Equal(BadIdentity, TextOf(() => Dek.Unwrap(vector.File, new Secret(line))));
    }

    [Fact]
    public void Unwrap_BadIdentityAndNoData_ChecksTheIdentityFirst()
    {
        var vector = AgeVectors.Get("bad-checksum-not-age");

        Assert.Equal(BadIdentity, TextOf(() => new AgeUnwrapper().Unwrap([], IdentityFor(vector))));
        Assert.Equal(BadIdentity, TextOf(() => new AgeUnwrapper().Unwrap(vector.File, IdentityFor(vector))));
    }

    [Fact]
    public void Unwrap_NullIdentity_Throws()
    {
        Assert.Throws<ArgumentNullException>(() => new AgeUnwrapper().Unwrap([], null!));
    }

    [Theory]
    [InlineData("no-mac-line")]
    [InlineData("body-line-of-65-characters")]
    [InlineData("stanza-with-no-argument")]
    public void Unwrap_ShapeBrokenHeader_GivesTheInvalidText(string shape)
    {
        var file = shape switch
        {
            "no-mac-line" => "age-encryption.org/v1\n-> x\nAAAA\n",
            "body-line-of-65-characters" => $"age-encryption.org/v1\n-> x\n{new string('A', 65)}\n--- AAAA\n",
            _ => "age-encryption.org/v1\n-> \n\n--- AAAA\n",
        };

        Assert.Equal(Invalid, TextOf(() => new AgeUnwrapper().Unwrap(Encoding.ASCII.GetBytes(file), SeedIdentity("a"))));
    }

    [Theory]
    [InlineData("-> x\n")]
    [InlineData("-> x\n\n")]
    [InlineData("-> x y z\nAAAA\n")]
    public void Unwrap_MillionBytesOfStanzaLines_GivesTheInvalidTextInUnderOneSecond(string unit)
    {
        var bytes = Encoding.ASCII.GetBytes("age-encryption.org/v1\n" + string.Concat(Enumerable.Repeat(unit, 1_000_000 / unit.Length)));
        var identity = SeedIdentity("a");
        var watch = Stopwatch.StartNew();

        var text = TextOf(() => new AgeUnwrapper().Unwrap(bytes, identity));

        Assert.Equal(Invalid, text);
        Assert.True(watch.ElapsedMilliseconds < 1000, $"took {watch.ElapsedMilliseconds} ms");
    }

    [Fact]
    public void Unwrap_ManyUnknownStanzasThenAMatchingOne_StaysFastAndOpens()
    {
        var vector = AgeVectors.Get("typage-one");
        var parts = Parts.Of(vector.File);
        var identity = IdentityFor(vector);
        var padding = string.Concat(Enumerable.Repeat("-> x y\nAAAA\n", 20_000));
        var big = Encoding.ASCII.GetBytes(parts.Version + "\n" + padding + parts.Stanza + "\n" + parts.Body + "\n" + parts.Mac + "\n");
        var watch = Stopwatch.StartNew();

        var text = TextOf(() => new AgeUnwrapper().Unwrap([.. big, .. parts.Payload], identity));

        Assert.Equal(Invalid, text);
        Assert.True(watch.ElapsedMilliseconds < 1000, $"took {watch.ElapsedMilliseconds} ms");
    }

    [Theory]
    [InlineData(512, true)]
    [InlineData(513, false)]
    public void Parse_PostQuantumStanzaCount_AllowsAtMost512(int count, bool allowed)
    {
        var parts = Parts.Of(AgeVectors.Get("typage-one").File);
        var stanzas = string.Concat(Enumerable.Repeat(parts.Stanza + "\n" + parts.Body + "\n", count));
        var header = Encoding.ASCII.GetBytes(parts.Version + "\n" + stanzas + parts.Mac + "\n");

        if (allowed)
            Assert.Equal(count, AgeFile.Parse(header).Stanzas.Count);
        else
            Assert.Equal(Invalid, Assert.Throws<AgeException>(() => AgeFile.Parse(header)).Message);
    }

    [Fact]
    public void Parse_HeaderLongerThanOneMebibyte_GivesTheInvalidText()
    {
        var parts = Parts.Of(AgeVectors.Get("typage-one").File);
        var padding = string.Concat(Enumerable.Repeat("-> x y\nAAAA\n", (1024 * 1024 / 12) + 1));
        var header = Encoding.ASCII.GetBytes(parts.Version + "\n" + padding + parts.Mac + "\n");

        Assert.Equal(Invalid, Assert.Throws<AgeException>(() => AgeFile.Parse(header)).Message);
    }

    public static TheoryData<string, string> Mutations() =>
        new()
        {
            { "share-padded", Invalid },
            { "share-noncanonical", Invalid },
            { "share-short", Invalid },
            { "body-31", Invalid },
            { "body-33", Invalid },
            { "args-3", Invalid },
            { "args-1", Invalid },
            { "mac-short", Invalid },
            { "mac-padded", Invalid },
            { "mac-no-space", Invalid },
            { "non-ascii", Invalid },
            { "version-cr", Invalid },
            { "trailing-space", Invalid },
            { "type-upper", NoMatch },
            { "extra-blank", Invalid },
            { "long-line", Invalid },
            { "unknown-first-garbage", Invalid },
            { "nonce-short", Invalid },
            { "no-payload", Invalid },
            { "ct-short", Invalid },
            { "ct-trailing", Invalid },
            { "no-final-newline", Invalid },
            { "no-body-line", Invalid },
            { "empty-body-48", Invalid },
            { "zero-x25519-share", Invalid },
            { "zero-x25519-then-real", Invalid },
        };

    [Theory]
    [MemberData(nameof(Mutations))]
    public void Unwrap_MutatedTypageFile_GivesTheClassOfTypage(string mutation, string expected)
    {
        var vector = AgeVectors.Get("typage-one");

        var file = Mutate(Parts.Of(vector.File), mutation);

        Assert.Equal(expected, TextOf(() => new AgeUnwrapper().Unwrap(file, IdentityFor(vector))));
    }

    [Fact]
    public void Unwrap_OriginalTypageFileBuiltFromItsParts_Opens()
    {
        var vector = AgeVectors.Get("typage-one");
        var parts = Parts.Of(vector.File);

        var plain = new AgeUnwrapper().Unwrap(Build(parts, [parts.Version, parts.Stanza, parts.Body, parts.Mac]), IdentityFor(vector));

        Assert.Equal(AgeVectors.TestOnlyKey, plain);
    }

    [Fact]
    public void Parse_HeaderOfAFixtureFile_ListsOnlyTheMlkemStanzasAndShowsNoBytesInToString()
    {
        var vector = AgeVectors.Get("unknown-first");

        var header = AgeFile.Parse(vector.File);

        var stanza = Assert.Single(header.Stanzas);
        Assert.Equal(2, stanza.ArgumentCount);
        Assert.Equal(32, stanza.Body.Length);
        foreach (var text in new[] { header.ToString(), stanza.ToString() })
        {
            Assert.DoesNotContain(stanza.Share, text, StringComparison.Ordinal);
            Assert.DoesNotContain(Convert.ToBase64String(stanza.Body), text, StringComparison.Ordinal);
            Assert.DoesNotContain(Convert.ToHexString(header.Mac), text, StringComparison.OrdinalIgnoreCase);
            Assert.DoesNotContain(Convert.ToBase64String(header.Mac), text, StringComparison.Ordinal);
        }
    }

    [Fact]
    public void Parse_FileThatIsNotAgeData_ThrowsTheInvalidText()
    {
        Assert.Equal(Invalid, TextOf(() => AgeFile.Parse(AgeVectors.Get("not-age").File)));
        Assert.Equal(Invalid, TextOf(() => AgeFile.Parse([])));
    }

    [Fact]
    public void Reader_Sources_UseOnlyTheAllowedBclCryptoAndNoProcessRegexOrReflection()
    {
        var folder = RepoPaths.Combine("native", "src", "Dg.Daemon", "DgDb");
        var files = new[] { "AgeUnwrapper.cs", "AgeFile.cs", "AgeBase64.cs", "AgeKey.cs" };
        var source = string.Concat(files.Select(name => File.ReadAllText(Path.Combine(folder, name))));

        foreach (var banned in new[] { "RandomNumberGenerator", "SHA384", "SHA512", "SHA3_", "SHA1", "Aes", "RSA", "ECDsa", "System.Reflection", "System.Text.RegularExpressions", "Process.Start", "ProcessLauncher", "GetEnvironmentVariable" })
            Assert.DoesNotContain(banned, source, StringComparison.Ordinal);
        Assert.Equal(source.Split("HMACSHA256.").Length, source.Split("SHA256.").Length);
        Assert.Contains("HKDF", source, StringComparison.Ordinal);
        Assert.Contains("HMACSHA256", source, StringComparison.Ordinal);
        Assert.Contains("CryptographicOperations", source, StringComparison.Ordinal);
    }

    [Fact]
    public void DgDbFolder_HasNoAgeRunnerAndNoProcessLauncher()
    {
        var folder = RepoPaths.Combine("native", "src", "Dg.Daemon", "DgDb");
        var source = string.Concat(Directory.GetFiles(folder, "*.cs").Select(File.ReadAllText));

        Assert.DoesNotContain("AgeRunner", source, StringComparison.Ordinal);
        Assert.DoesNotContain("ProcessLauncher", source, StringComparison.Ordinal);
    }

    private static byte[] Build(Parts parts, IReadOnlyList<string> header, byte[]? payload = null) =>
        [.. Encoding.Latin1.GetBytes(string.Join("\n", header) + "\n"), .. payload ?? parts.Payload];

    private static string Base64NoPad(byte[] bytes) => Convert.ToBase64String(bytes).TrimEnd('=');

    private static byte[] Mutate(Parts p, string name)
    {
        var lastIndex = Alphabet.IndexOf(p.Share[^1], StringComparison.Ordinal);
        var zero = new byte[1120];
        for (var i = 0; i < 1088; i++)
            zero[i] = (byte)((i * 31 + 7) & 255);
        var zeroStanza = "-> mlkem768x25519 " + Base64NoPad(zero);
        string[] Header(string? version = null, string? stanza = null, string? body = null, string? mac = null) =>
            [version ?? p.Version, stanza ?? p.Stanza, body ?? p.Body, mac ?? p.Mac];
        return name switch
        {
            "share-padded" => Build(p, Header(stanza: p.Stanza + "=")),
            "share-noncanonical" => Build(p, Header(stanza: "-> mlkem768x25519 " + p.Share[..^1] + Alphabet[lastIndex | 1])),
            "share-short" => Build(p, Header(stanza: "-> mlkem768x25519 " + p.Share[..^4])),
            "body-31" => Build(p, Header(body: p.Body[..^1])),
            "body-33" => Build(p, Header(body: p.Body + "A")),
            "args-3" => Build(p, Header(stanza: p.Stanza + " extra")),
            "args-1" => Build(p, Header(stanza: "-> mlkem768x25519")),
            "mac-short" => Build(p, Header(mac: p.Mac[..^1])),
            "mac-padded" => Build(p, Header(mac: p.Mac + "=")),
            "mac-no-space" => Build(p, Header(mac: "---" + p.Mac[4..])),
            "non-ascii" => Build(p, Header(body: p.Body[..5] + "\u0080" + p.Body[6..])),
            "version-cr" => Build(p, Header(version: p.Version + "\r")),
            "trailing-space" => Build(p, Header(stanza: p.Stanza + " ")),
            "type-upper" => Build(p, Header(stanza: "-> MLKEM768X25519 " + p.Share)),
            "extra-blank" => Build(p, [p.Version, p.Stanza, p.Body, "", p.Mac]),
            "long-line" => Build(p, [p.Version, "-> x", new string('A', 65), p.Mac]),
            "unknown-first-garbage" => Build(p, [p.Version, "-> x", "AAAA", p.Stanza, p.Body, p.Mac]),
            "nonce-short" => [.. Encoding.Latin1.GetBytes(p.HeaderText), .. p.Payload[..10]],
            "no-payload" => Encoding.Latin1.GetBytes(p.HeaderText),
            "ct-short" => [.. Encoding.Latin1.GetBytes(p.HeaderText), .. p.Payload[..31]],
            "ct-trailing" => [.. Encoding.Latin1.GetBytes(p.HeaderText), .. p.Payload, 0],
            "no-final-newline" => Encoding.Latin1.GetBytes(p.HeaderText[..^1]),
            "no-body-line" => Encoding.Latin1.GetBytes(p.Version + "\n" + p.Stanza + "\n"),
            "empty-body-48" => Build(p, [p.Version, "-> x", new string('A', 64), "", p.Stanza, p.Body, p.Mac]),
            "zero-x25519-share" => Build(p, [p.Version, zeroStanza, p.Body, p.Mac]),
            "zero-x25519-then-real" => Build(p, [p.Version, zeroStanza, p.Body, p.Stanza, p.Body, p.Mac]),
            _ => throw new ArgumentOutOfRangeException(nameof(name), name, null),
        };
    }

    private sealed record Parts(string Version, string Stanza, string Body, string Mac, byte[] Payload)
    {
        public string Share => Stanza.Split(' ')[2];

        public string HeaderText => string.Join("\n", Version, Stanza, Body, Mac) + "\n";

        public static Parts Of(byte[] file)
        {
            var text = Encoding.Latin1.GetString(file);
            var macStart = text.IndexOf("\n--- ", StringComparison.Ordinal) + 1;
            var macEnd = text.IndexOf('\n', macStart);
            var lines = text[..macEnd].Split('\n');
            return new Parts(lines[0], lines[1], lines[2], lines[3], file[(macEnd + 1)..]);
        }
    }
}
