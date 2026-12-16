using Dg.Core.Json;

namespace Dg.Core.Daemon;

/// <summary>Builds JsValue trees with the key order and duplicate-key rules of a JS object.</summary>
public static class JsRecords
{
    public static bool IsRecord(JsValue? value) => value is { Kind: JsKind.Object };

    public static JsValue Object(IEnumerable<KeyValuePair<string, JsValue>> properties)
    {
        ArgumentNullException.ThrowIfNull(properties);
        var builder = new JsObjectBuilder();
        foreach (var (key, value) in properties)
            builder.Set(key, value);
        return JsValue.FromProperties(builder.Build());
    }

    public static JsValue Array(IEnumerable<JsValue> items)
    {
        ArgumentNullException.ThrowIfNull(items);
        return JsValue.FromItems([.. items]);
    }

    public static JsValue Strings(IEnumerable<string> items)
    {
        ArgumentNullException.ThrowIfNull(items);
        List<JsValue> values = [];
        foreach (var item in items)
            values.Add(JsValue.FromString(item));
        return JsValue.FromItems([.. values]);
    }

    public static JsValue String(string text)
    {
        ArgumentNullException.ThrowIfNull(text);
        return JsValue.FromString(text);
    }

    public static string Quote(string text) => System.Text.Encoding.UTF8.GetString(JsJson.Stringify(String(text)));

    public static JsValue Number(double value) => JsValue.FromNumber(value);

    public static JsValue Bool(bool value) => value ? JsValue.True : JsValue.False;
}
