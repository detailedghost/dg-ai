using Dg.Core.Daemon;
using Dg.Core.Json;

namespace Dg.Daemon.Jobs;

/// <summary>A JS object under change: a set keeps the key in place, a new key goes last, as a spread and an assignment do.</summary>
internal sealed class JsDraft
{
    private readonly List<KeyValuePair<string, JsValue>> _properties;

    private JsDraft(List<KeyValuePair<string, JsValue>> properties) => _properties = properties;

    public static JsDraft From(JsValue record) => new([.. record.Properties]);

    public JsValue? this[string key]
    {
        get
        {
            var at = IndexOf(key);
            return at < 0 ? null : _properties[at].Value;
        }
    }

    public void Set(string key, JsValue value)
    {
        var at = IndexOf(key);
        if (at < 0)
            _properties.Add(new(key, value));
        else
            _properties[at] = new(key, value);
    }

    public void Remove(string key)
    {
        var at = IndexOf(key);
        if (at >= 0)
            _properties.RemoveAt(at);
    }

    public JsValue ToJs() => JsRecords.Object(_properties);

    private int IndexOf(string key) => _properties.FindIndex(property => string.Equals(property.Key, key, StringComparison.Ordinal));
}
