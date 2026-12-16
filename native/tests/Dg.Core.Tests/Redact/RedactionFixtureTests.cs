using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Dg.Core.Redact;
using Dg.Core.Tests.Daemon;

namespace Dg.Core.Tests.Redact;

public sealed class RedactionFixtureTests
{
    private const string File = "redact/redact.json";

    public static TheoryData<string> RowNames() => DaemonFixtures.RowNames(File, where: row => !row.TryGetProperty("repeat", out _));

    private static string? Run(JsonElement row, string message)
    {
        var registry = new SecretRegistry();
        foreach (var noted in Strings(row, "noted"))
            registry.Note(noted);
        var environment = new Dictionary<string, string?>();
        if (row.TryGetProperty("env", out var env))
        {
            foreach (var variable in env.EnumerateObject())
                environment[variable.Name] = variable.Value.GetString();
        }
        var patterns = new List<RedactPattern>();
        if (row.TryGetProperty("extraPatterns", out var extra))
        {
            foreach (var pattern in extra.EnumerateArray())
                patterns.Add(new RedactPattern(new Regex(pattern.Text("source")!, RegexOptions.CultureInvariant), pattern.Text("replacement")!));
        }
        var options = new RedactOptions
        {
            Literals = Strings(row, "literals"),
            ExtraPatterns = patterns,
            Registry = registry,
            Environment = environment,
        };
        var secrets = Strings(row, "secrets");
        return row.Text("fn") switch
        {
            "text" => Redaction.Text(message, secrets, options),
            "secrets" => Redaction.Secrets(message, secrets, options),
            "literals" => Redaction.Literals(message, secrets),
            "maskJson" => Redaction.MaskJsonStrings(
                message,
                row.Text("mask") == "bracket" ? value => $"<{value}>" : value => Redaction.Text(value, null, options)
            ),
            "unknown" => (string?)Redaction.Unknown(message),
            var other => throw new InvalidOperationException($"unknown fixture function {other}"),
        };
    }

    private static List<string> Strings(JsonElement row, string property)
    {
        var values = new List<string>();
        if (row.TryGetProperty(property, out var array))
        {
            foreach (var item in array.EnumerateArray())
                values.Add(item.GetString()!);
        }
        return values;
    }

    [Theory]
    [MemberData(nameof(RowNames))]
    public void Redaction_FixtureRow_EqualsTheBunOutput(string name)
    {
        var row = DaemonFixtures.Row(File, name);
        var message = row.GetProperty("message").GetString()!;

        Assert.Equal(row.Text("expected"), Run(row, message));
    }

    [Fact]
    public void Text_LineNearTheLogSizeCap_EqualsTheBunOutput()
    {
        var row = DaemonFixtures.Row(File, "line-near-the-log-size-cap");
        var repeat = row.GetProperty("repeat");
        var message = new string(repeat.GetProperty("text").GetString()![0], repeat.GetProperty("count").GetInt32()) + repeat.GetProperty("suffix").GetString();

        var output = Redaction.Text(message, null, new RedactOptions { Registry = new SecretRegistry(), Environment = new Dictionary<string, string?>() });

        Assert.Equal(row.GetProperty("expectedLength").GetInt32(), output.Length);
        Assert.Equal(row.GetProperty("expectedSha256").GetString(), Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(output))));
    }

    [Fact]
    public void Text_KelvinSignInsideACredentialName_IsNotMatchedAsTheLetterK()
    {
        var options = new RedactOptions { Registry = new SecretRegistry(), Environment = new Dictionary<string, string?>() };

        Assert.Equal("cooKie: abcdefgh", Redaction.Text("cooKie: abcdefgh", null, options));
        Assert.Equal("[redacted]", Redaction.Text("cookie: abcdefgh", null, options));
    }

    [Fact]
    public void Text_WithoutAnEnvironmentOverride_ReadsTheProcessEnvironmentAtCallTime()
    {
        const string name = "DG_REDACTION_TEST_API_TOKEN";
        var value = "env-token-" + Guid.NewGuid().ToString("N");
        var registry = new SecretRegistry();
        Environment.SetEnvironmentVariable(name, value);
        try
        {
            var masked = Redaction.Text($"leak {value} here", null, new RedactOptions { Registry = registry });

            Assert.Equal("leak [redacted] here", masked);
        }
        finally
        {
            Environment.SetEnvironmentVariable(name, null);
        }
        Assert.Equal($"leak {value} here", Redaction.Text($"leak {value} here", null, new RedactOptions { Registry = registry }));
    }

    [Fact]
    public void Unknown_NonStringValue_ComesBackAsTheSameReference()
    {
        var value = new object();

        Assert.Same(value, Redaction.Unknown(value));
    }

    [Fact]
    public void Unknown_Exception_ComesBackWithARedactedMessageAndTheSameTypeName()
    {
        var failure = new InvalidOperationException("failed with Bearer abcdef123456");

        var redacted = Assert.IsType<InvalidOperationException>(Redaction.Unknown(failure));

        Assert.Equal("failed with Bearer [redacted]", redacted.Message);
    }

    [Fact]
    public void Unknown_String_ComesBackRedacted()
    {
        Assert.Equal("Bearer [redacted]", Redaction.Unknown("Bearer abcdef123456"));
    }

    [Fact]
    public void Unknown_Null_ComesBackNull()
    {
        Assert.Null(Redaction.Unknown(null));
    }

    [Fact]
    public void Unknown_ArgumentException_KeepsItsTypeAndRedactsTheMessage()
    {
        var redacted = Assert.IsType<ArgumentException>(Redaction.Unknown(new ArgumentException("bad Bearer abcdef123456")));

        Assert.StartsWith("bad Bearer [redacted]", redacted.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void Unknown_ExceptionOfAnotherType_ComesBackAsAPlainExceptionWithARedactedMessage()
    {
        var redacted = Redaction.Unknown(new TimeoutException("slow Bearer abcdef123456"));

        var failure = Assert.IsType<Exception>(redacted);
        Assert.Equal("slow Bearer [redacted]", failure.Message);
    }

    [Fact]
    public void MaskJsonStrings_InvalidJson_GivesNull()
    {
        Assert.Null(Redaction.MaskJsonStrings("{\"a\":", value => value));
    }

    [Fact]
    public void MaskJsonStrings_SecretKeyWithALongValue_MasksItAndKeepsTheLayout()
    {
        var masked = Redaction.MaskJsonStrings("{ \"token\": \"abcdefgh\",\n \"note\": \"hi\" }", value => value);

        Assert.Equal("{ \"token\": \"[redacted]\",\n \"note\": \"hi\" }", masked);
    }

    [Fact]
    public void MaskJsonStrings_SecretKeyWithAShortValue_LeavesItToTheMaskFunction()
    {
        var masked = Redaction.MaskJsonStrings("{\"token\":\"abc\"}", value => value.Replace("abc", "xyz", StringComparison.Ordinal));

        Assert.Equal("{\"token\":\"xyz\"}", masked);
    }

    [Fact]
    public void Literals_ClippedStartOfASecret_IsMaskedBeforeTheEllipsis()
    {
        Assert.Equal("seen [redacted]… end", Redaction.Literals("seen abcdef… end", ["abcdefghij"]));
    }

    [Fact]
    public void Secrets_Email_IsKeptBecauseOnlyTextMasksEmails()
    {
        Assert.Equal("mail a@b.com", Redaction.Secrets("mail a@b.com"));
        Assert.Equal("mail [redacted]", Redaction.Text("mail a@b.com"));
    }
}
