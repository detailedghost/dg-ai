using System.Globalization;
using System.Text.Encodings.Web;
using System.Text.Json;

namespace Dg.Phone.Receive;

public sealed record PushState(bool Dirty, long NotBefore, string Hash, long Since, long Cursor)
{
    public const string Setting = "roster_push";

    public string ToJson() =>
        string.Create(
            CultureInfo.InvariantCulture,
            $"{{\"dirty\":{(Dirty ? "true" : "false")},\"notBefore\":{NotBefore},\"hash\":\"{JsonEncodedText.Encode(Hash, JavaScriptEncoder.UnsafeRelaxedJsonEscaping)}\",\"since\":{Since},\"cursor\":{Cursor}}}"
        );

    public static PushState? FromJson(string? json)
    {
        if (json is null)
            return null;
        try
        {
            using var document = JsonDocument.Parse(json);
            var root = document.RootElement;
            if (
                root.ValueKind != JsonValueKind.Object
                || !root.TryGetProperty("dirty", out var dirty)
                || dirty.ValueKind is not (JsonValueKind.True or JsonValueKind.False)
                || !root.TryGetProperty("notBefore", out var notBefore)
                || !notBefore.TryGetInt64(out var notBeforeValue)
                || !root.TryGetProperty("hash", out var hash)
                || hash.ValueKind != JsonValueKind.String
                || !root.TryGetProperty("since", out var since)
                || !since.TryGetInt64(out var sinceValue)
                || !root.TryGetProperty("cursor", out var cursor)
                || !cursor.TryGetInt64(out var cursorValue)
            )
                return null;
            return new PushState(
                dirty.GetBoolean(),
                notBeforeValue,
                hash.GetString()!,
                sinceValue,
                cursorValue
            );
        }
        catch (JsonException)
        {
            return null;
        }
    }
}
