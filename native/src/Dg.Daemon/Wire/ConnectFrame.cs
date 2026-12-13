using Dg.Core.Credentials;
using Dg.Core.Json;

namespace Dg.Daemon.Wire;

public sealed record ConnectHandshake(
    string SessionId,
    Secret Token,
    double ProtocolVersion,
    string? ExtensionVersion,
    IReadOnlyList<string>? PwExtVerbs
)
{
    private bool PrintMembers(System.Text.StringBuilder builder)
    {
        builder.Append("SessionId = ").Append(SessionId).Append(", ProtocolVersion = ").Append(ProtocolVersion);
        return true;
    }
}

public static class ConnectFrame
{
    public const int MaxPwExtVerbs = 64;
    public const int MaxPwExtVerbChars = 32;

    public static bool IsConnectHandshake(JsValue? value)
    {
        if (value is not { Kind: JsKind.Object })
            return false;
        return IsText(value, "type", "connect")
            && IsText(value, "sessionId")
            && IsText(value, "token")
            && value.TryGetProperty("protocolVersion", out var version)
            && version is { Kind: JsKind.Number }
            && (!value.TryGetProperty("extensionVersion", out var extension) || extension is { Kind: JsKind.String })
            && (!value.TryGetProperty("pwExtVerbs", out var verbs) || AreVerbs(verbs));
    }

    public static ConnectHandshake Read(JsValue value)
    {
        ArgumentNullException.ThrowIfNull(value);
        string[]? verbs = null;
        if (value.TryGetProperty("pwExtVerbs", out var listed) && listed is { Kind: JsKind.Array })
        {
            verbs = new string[listed.Items.Count];
            for (var i = 0; i < verbs.Length; i++)
                verbs[i] = listed.Items[i].AsString();
        }
        return new ConnectHandshake(
            WireCheck.Get(value, "sessionId")!.AsString(),
            new Secret(WireCheck.Get(value, "token")!.AsString()),
            WireCheck.Get(value, "protocolVersion")!.AsNumber(),
            value.TryGetProperty("extensionVersion", out var extension) ? extension!.AsString() : null,
            verbs
        );
    }

    private static bool IsText(JsValue record, string name, string? expected = null) =>
        record.TryGetProperty(name, out var value)
        && value is { Kind: JsKind.String }
        && (expected is null || string.Equals(value.AsString(), expected, StringComparison.Ordinal));

    private static bool AreVerbs(JsValue? value)
    {
        if (value is not { Kind: JsKind.Array } || value.Items.Count > MaxPwExtVerbs)
            return false;
        foreach (var item in value.Items)
        {
            if (item is not { Kind: JsKind.String } || item.AsString().Length > MaxPwExtVerbChars)
                return false;
        }
        return true;
    }
}
