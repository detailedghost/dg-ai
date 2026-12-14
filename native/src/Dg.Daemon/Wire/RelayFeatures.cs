namespace Dg.Daemon.Wire;

public sealed record RelayFeature(string Name, IReadOnlyDictionary<string, string> Frames, IReadOnlyList<string> Inbound, int? DefaultTimeoutMs);

public static class RelayFeatures
{
    public static RelayFeature PwExt { get; } =
        new(
            "pw-ext",
            new Dictionary<string, string>(StringComparer.Ordinal)
            {
                ["cliRequest"] = PwExtFormat.CliRequestType,
                ["cliResult"] = "cli-pw-ext-result",
                ["cliCancel"] = PwExtFormat.CliCancelType,
                ["browserRequest"] = PwExtFormat.BrowserRequestType,
                ["browserResult"] = PwExtFormat.BrowserResultType,
                ["browserCancel"] = PwExtFormat.BrowserCancelType,
            },
            [PwExtFormat.BrowserResultType],
            PwExtFormat.DefaultTimeoutMs
        );

    public static RelayFeature Proto { get; } =
        new(
            "proto",
            new Dictionary<string, string>(StringComparer.Ordinal)
            {
                ["cliRequest"] = ProtoFormat.CliRequestType,
                ["cliResult"] = ProtoFormat.CliResultType,
                ["browserRequest"] = ProtoFormat.BrowserRequestType,
                ["browserResult"] = ProtoFormat.BrowserResultType,
                ["browserProgress"] = ProtoFormat.BrowserProgressType,
            },
            [ProtoFormat.BrowserResultType, ProtoFormat.BrowserProgressType],
            null
        );

    public static RelayFeature Inbox { get; } =
        new(
            "inbox",
            new Dictionary<string, string>(StringComparer.Ordinal)
            {
                ["cliRequest"] = InboxFormat.CliRequestType,
                ["cliResult"] = InboxFormat.CliResultType,
                ["browserRequest"] = InboxFormat.BrowserRequestType,
                ["browserResult"] = InboxFormat.BrowserResultType,
            },
            [InboxFormat.BrowserResultType],
            InboxFormat.DefaultTimeoutMs
        );

    public static bool VersionAtLeast(string? version, IReadOnlyList<int> floor)
    {
        ArgumentNullException.ThrowIfNull(floor);
        if (version is null || !TryVersion(version, out var actual))
            return false;
        for (var i = 0; i < 3; i++)
        {
            if (actual[i] != floor[i])
                return actual[i] > floor[i];
        }
        return true;
    }

    private static bool TryVersion(string text, out double[] parts)
    {
        parts = new double[3];
        var at = 0;
        for (var i = 0; i < 3; i++)
        {
            var start = at;
            while (at < text.Length && WireScan.IsDigit(text[at]))
                at++;
            if (at == start)
                return false;
            parts[i] = double.Parse(text.AsSpan(start, at - start), System.Globalization.CultureInfo.InvariantCulture);
            if (i < 2)
            {
                if (at >= text.Length || text[at] != '.')
                    return false;
                at++;
            }
        }
        if (at == text.Length)
            return true;
        if (text[at] is not ('+' or '-'))
            return false;
        for (var i = at + 1; i < text.Length; i++)
        {
            if (text[i] is '\n' or '\r' || text[i] == (char)0x2028 || text[i] == (char)0x2029)
                return false;
        }
        return true;
    }
}
