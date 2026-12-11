using System.Collections;
using System.Text;
using System.Text.RegularExpressions;
using Dg.Core.Json;

namespace Dg.Core.Redact;

public static partial class Redaction
{
    public const string Redacted = "[redacted]";

    private const int MinSecretLength = 8;
    private const int MinClippedStart = 3;
    private const string BatchSeparator = "\n\0\n";

    private static readonly string[] SecretKeys =
    [
        "token",
        "accessToken",
        "refreshToken",
        "apiKey",
        "authorization",
        "password",
        "secret",
        "cookie",
    ];

    private static readonly string[] SecretNameWords =
    [
        "SECRET",
        "TOKEN",
        "PASSWORD",
        "API_KEY",
        "COOKIE",
        "CREDENTIAL",
        "PRIVATE_KEY",
    ];

    private static readonly RedactPattern Email = new(EmailRegex(), "$1" + Redacted);

    private static readonly RedactPattern[] SecretPatterns =
    [
        new(BearerRegex(), "Bearer " + Redacted),
        new(HeaderRegex(), Redacted),
        new(QueryRegex(), "$1" + Redacted),
        new(ChatRegex(), "$1" + Redacted),
        new(EnvAssignRegex(), "$1=" + Redacted),
        new(ProviderKeyRegex(), Redacted),
        new(JwtRegex(), Redacted),
        new(JsonSecretRegex(), "\"$1\":\"" + Redacted + "\""),
    ];

    private static readonly RedactPattern[] AllPatterns = [Email, .. SecretPatterns];

    public static string Text(string message, IReadOnlyList<string>? secrets = null, RedactOptions? options = null) =>
        RedactWith(AllPatterns, message, secrets, options);

    public static string Secrets(string message, IReadOnlyList<string>? secrets = null, RedactOptions? options = null) =>
        RedactWith(SecretPatterns, message, secrets, options);

    public static string Literals(string message, IReadOnlyList<string> secrets)
    {
        ArgumentNullException.ThrowIfNull(message);
        ArgumentNullException.ThrowIfNull(secrets);
        var forms = LiteralForms(secrets);
        var literals = SortedLongestFirst(forms);
        var whole = message;
        foreach (var literal in literals)
            whole = whole.Replace(literal, Redacted, StringComparison.Ordinal);
        foreach (var secret in literals)
        {
            for (var size = secret.Length - 1; size >= MinClippedStart; size--)
                whole = whole.Replace(secret[..size] + "\u2026", Redacted + "\u2026", StringComparison.Ordinal);
        }
        return whole;
    }

    public static string? MaskJsonStrings(string text, Func<string, string> maskString)
    {
        ArgumentNullException.ThrowIfNull(text);
        ArgumentNullException.ThrowIfNull(maskString);
        if (!JsJson.TryParseText(text, out _))
            return null;
        var values = new List<string>();
        var secretAt = new List<bool>();
        string? key = null;
        foreach (Match match in JsonTokenRegex().Matches(text))
        {
            if (match.Value[0] != '"')
            {
                key = null;
                continue;
            }
            var colon = match.Groups[1].Success;
            var value = DecodeString(match.Value[..(match.Length - match.Groups[1].Length)]);
            values.Add(value);
            secretAt.Add(!colon && key is not null && Array.IndexOf(SecretKeys, key) >= 0 && value.Length >= MinSecretLength);
            key = colon ? value : null;
        }
        var masked = MaskedBatch(values, maskString);
        var index = 0;
        return JsonTokenRegex()
            .Replace(
                text,
                match =>
                {
                    if (match.Value[0] != '"')
                        return match.Value;
                    var output = secretAt[index] ? Redacted : masked[index];
                    index++;
                    return "\"" + JsEscape.Text(output) + "\"" + (match.Groups[1].Success ? match.Groups[1].Value : "");
                }
            );
    }

    public static object? Unknown(object? value) =>
        value switch
        {
            string text => Text(text),
            Exception failure => Copy(failure),
            _ => value,
        };

    private static Exception Copy(Exception failure)
    {
        var message = Text(failure.Message);
        return failure switch
        {
            InvalidOperationException => new InvalidOperationException(message),
            ArgumentException => new ArgumentException(message),
            IOException => new IOException(message),
            UnauthorizedAccessException => new UnauthorizedAccessException(message),
            _ => new Exception(message),
        };
    }

    private static string[] MaskedBatch(List<string> values, Func<string, string> maskString)
    {
        var batch = Array.Empty<string>();
        var hasSeparator = false;
        foreach (var value in values)
            hasSeparator |= value.Contains(BatchSeparator, StringComparison.Ordinal);
        if (!hasSeparator)
            batch = maskString(string.Join(BatchSeparator, values)).Split(BatchSeparator);
        if (batch.Length == values.Count)
            return batch;
        var each = new string[values.Count];
        for (var i = 0; i < each.Length; i++)
            each[i] = maskString(values[i]);
        return each;
    }

    private static string DecodeString(string literal) =>
        JsJson.TryParseText(literal, out var parsed) && parsed!.Kind == JsKind.String
            ? parsed.AsString()
            : throw new FormatException("the JSON string token cannot be decoded");

    private static string RedactWith(
        RedactPattern[] patterns,
        string message,
        IReadOnlyList<string>? secrets,
        RedactOptions? options
    )
    {
        ArgumentNullException.ThrowIfNull(message);
        if (message.Length == 0)
            return message;
        var masked = new bool[message.Length];
        foreach (var value in MaskedValues(secrets, options))
            MarkAll(masked, message, value);
        foreach (var pattern in patterns)
            MarkMatches(masked, message, pattern);
        if (options is not null)
        {
            foreach (var pattern in options.ExtraPatterns)
                MarkMatches(masked, message, pattern);
        }
        MarkEscapes(masked, message);
        return Assemble(masked, message);
    }

    private static List<string> MaskedValues(IReadOnlyList<string>? secrets, RedactOptions? options)
    {
        var values = new List<string>();
        if (secrets is not null)
        {
            foreach (var secret in secrets)
            {
                if (secret.Length >= MinSecretLength)
                    values.Add(secret);
            }
        }
        values.AddRange(SecretRegistry.Default.Snapshot());
        if (options?.Registry is { } registry && !ReferenceEquals(registry, SecretRegistry.Default))
            values.AddRange(registry.Snapshot());
        AddEnvironmentSecrets(values, options?.Environment);
        if (options is { Literals.Count: > 0 })
            values.AddRange(LiteralForms(options.Literals));
        return values;
    }

    private static void AddEnvironmentSecrets(List<string> values, IReadOnlyDictionary<string, string?>? environment)
    {
        if (environment is not null)
        {
            foreach (var (name, value) in environment)
                AddIfSecret(values, name, value);
            return;
        }
        foreach (DictionaryEntry entry in System.Environment.GetEnvironmentVariables())
            AddIfSecret(values, (string)entry.Key, (string?)entry.Value);
    }

    private static void AddIfSecret(List<string> values, string name, string? value)
    {
        if (string.IsNullOrEmpty(value) || value.Length < MinSecretLength)
            return;
        foreach (var word in SecretNameWords)
        {
            if (ContainsAsciiIgnoreCase(name, word))
            {
                values.Add(value);
                return;
            }
        }
    }

    private static bool ContainsAsciiIgnoreCase(string text, string upperWord)
    {
        for (var start = 0; start + upperWord.Length <= text.Length; start++)
        {
            var matched = true;
            for (var i = 0; i < upperWord.Length && matched; i++)
            {
                var expected = upperWord[i];
                var actual = text[start + i];
                matched = actual == expected || (expected is >= 'A' and <= 'Z' && actual == (expected | 0x20));
            }
            if (matched)
                return true;
        }
        return false;
    }

    private static void MarkAll(bool[] masked, string message, string value)
    {
        for (var at = message.IndexOf(value, StringComparison.Ordinal); at >= 0; )
        {
            Array.Fill(masked, true, at, value.Length);
            at = at + 1 <= message.Length ? message.IndexOf(value, at + 1, StringComparison.Ordinal) : -1;
        }
    }

    private static void MarkMatches(bool[] masked, string message, RedactPattern pattern)
    {
        foreach (Match match in pattern.Pattern.Matches(message))
        {
            var expanded = Expand(pattern.Replacement, match);
            var (head, tail) = KeptEnds(match.Value, expanded);
            var from = match.Index + head;
            var count = match.Length - tail - head;
            if (count > 0)
                Array.Fill(masked, true, from, count);
        }
    }

    private static string Expand(string replacement, Match match)
    {
        if (!replacement.Contains('$', StringComparison.Ordinal))
            return replacement;
        var builder = new StringBuilder(replacement.Length);
        for (var i = 0; i < replacement.Length; i++)
        {
            if (replacement[i] == '$' && i + 1 < replacement.Length && replacement[i + 1] is >= '0' and <= '9')
            {
                var group = replacement[i + 1] - '0';
                if (group < match.Groups.Count)
                    builder.Append(match.Groups[group].Value);
                i++;
            }
            else
                builder.Append(replacement[i]);
        }
        return builder.ToString();
    }

    private static (int Head, int Tail) KeptEnds(string match, string expanded)
    {
        var at = expanded.IndexOf(Redacted, StringComparison.Ordinal);
        var before = at < 0 ? "" : expanded[..at];
        var after = at < 0 ? "" : expanded[(at + Redacted.Length)..];
        var head = 0;
        while (head < match.Length && head < before.Length && match[head] == before[head])
            head++;
        var tail = 0;
        while (
            tail < match.Length - head
            && tail < after.Length
            && match[match.Length - 1 - tail] == after[after.Length - 1 - tail]
        )
            tail++;
        return (head, tail);
    }

    private static void MarkEscapes(bool[] masked, string message)
    {
        for (var at = message.IndexOf('\\', StringComparison.Ordinal); at >= 0; )
        {
            var end = at + (IsUnicodeEscape(message, at) ? 6 : 2);
            var stop = Math.Min(end, message.Length);
            if (Array.IndexOf(masked, true, at, stop - at) >= 0)
                Array.Fill(masked, true, at, stop - at);
            at = end < message.Length ? message.IndexOf('\\', end) : -1;
        }
    }

    private static bool IsUnicodeEscape(string message, int backslash)
    {
        if (backslash + 6 > message.Length || message[backslash + 1] != 'u')
            return false;
        for (var i = backslash + 2; i < backslash + 6; i++)
        {
            if (message[i] is not ((>= '0' and <= '9') or (>= 'a' and <= 'f') or (>= 'A' and <= 'F')))
                return false;
        }
        return true;
    }

    private static string Assemble(bool[] masked, string message)
    {
        if (Array.IndexOf(masked, true) < 0)
            return message;
        var builder = new StringBuilder(message.Length);
        var start = 0;
        for (var i = 1; i <= message.Length; i++)
        {
            if (i < message.Length && masked[i] == masked[start])
                continue;
            if (masked[start])
                builder.Append(Redacted);
            else
                builder.Append(message, start, i - start);
            start = i;
        }
        return builder.ToString();
    }

    private static List<string> LiteralForms(IReadOnlyList<string> secrets)
    {
        var forms = new List<string>();
        var seen = new HashSet<string>(StringComparer.Ordinal);
        foreach (var secret in secrets)
        {
            if (secret.Length == 0)
                continue;
            var encoded = EncodeUriComponent(secret);
            var form = EncodeForm(secret);
            Span<string> candidates =
            [
                secret,
                CollapseWhiteSpace(secret),
                JsEscape.Text(secret),
                secret.Replace("\r", "", StringComparison.Ordinal).Replace("\n", "", StringComparison.Ordinal),
                encoded,
                LowerPercentHex(encoded),
                encoded.Replace("%20", "+", StringComparison.Ordinal),
                form,
                LowerPercentHex(form),
            ];
            foreach (var candidate in candidates)
            {
                if (candidate.Length > 0 && seen.Add(candidate))
                    forms.Add(candidate);
            }
        }
        return forms;
    }

    private static string[] SortedLongestFirst(List<string> forms)
    {
        var order = new (string Text, int Index)[forms.Count];
        for (var i = 0; i < order.Length; i++)
            order[i] = (forms[i], i);
        Array.Sort(
            order,
            static (a, b) => a.Text.Length != b.Text.Length ? b.Text.Length.CompareTo(a.Text.Length) : a.Index.CompareTo(b.Index)
        );
        var sorted = new string[order.Length];
        for (var i = 0; i < sorted.Length; i++)
            sorted[i] = order[i].Text;
        return sorted;
    }

    private static string CollapseWhiteSpace(string text)
    {
        var builder = new StringBuilder(text.Length);
        var inRun = false;
        foreach (var c in text)
        {
            if (!JsWhiteSpace.Is(c))
            {
                builder.Append(c);
                inRun = false;
            }
            else if (!inRun)
            {
                builder.Append(' ');
                inRun = true;
            }
        }
        return builder.ToString();
    }

    private static string LowerPercentHex(string text)
    {
        var chars = text.ToCharArray();
        for (var i = 0; i + 2 < chars.Length; i++)
        {
            if (chars[i] == '%' && IsUpperHex(chars[i + 1]) && IsUpperHex(chars[i + 2]))
            {
                chars[i + 1] = char.ToLowerInvariant(chars[i + 1]);
                chars[i + 2] = char.ToLowerInvariant(chars[i + 2]);
                i += 2;
            }
        }
        return new string(chars);
    }

    private static bool IsUpperHex(char c) => c is (>= '0' and <= '9') or (>= 'A' and <= 'F');

    private static string EncodeUriComponent(string text) => PercentEncode(text, "-_.!~*'()", spaceAsPlus: false);

    private static string EncodeForm(string text) => PercentEncode(text, "*-._", spaceAsPlus: true);

    private static string PercentEncode(string text, string unreserved, bool spaceAsPlus)
    {
        var builder = new StringBuilder(text.Length);
        foreach (var b in Encoding.UTF8.GetBytes(text))
        {
            var c = (char)b;
            if (b < 0x80 && (char.IsAsciiLetterOrDigit(c) || unreserved.Contains(c, StringComparison.Ordinal)))
                builder.Append(c);
            else if (b == ' ' && spaceAsPlus)
                builder.Append('+');
            else
                builder.Append('%').Append(b.ToString("X2", System.Globalization.CultureInfo.InvariantCulture));
        }
        return builder.ToString();
    }
}
