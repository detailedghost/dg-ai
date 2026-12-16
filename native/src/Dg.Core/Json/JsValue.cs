namespace Dg.Core.Json;

public sealed class JsValue
{
    public static readonly JsValue Null = new(JsKind.Null);
    public static readonly JsValue True = new(JsKind.Boolean, flag: true);
    public static readonly JsValue False = new(JsKind.Boolean);

    private readonly bool _flag;
    private readonly double _number;
    private readonly string? _text;
    private readonly JsValue[]? _items;
    private readonly KeyValuePair<string, JsValue>[]? _properties;

    private JsValue(
        JsKind kind,
        bool flag = false,
        double number = 0,
        string? text = null,
        JsValue[]? items = null,
        KeyValuePair<string, JsValue>[]? properties = null
    )
    {
        Kind = kind;
        _flag = flag;
        _number = number;
        _text = text;
        _items = items;
        _properties = properties;
    }

    public JsKind Kind { get; }

    public IReadOnlyList<JsValue> Items => _items ?? [];

    public IReadOnlyList<KeyValuePair<string, JsValue>> Properties => _properties ?? [];

    public bool AsBoolean() => Kind == JsKind.Boolean ? _flag : throw Wrong(JsKind.Boolean);

    public double AsNumber() => Kind == JsKind.Number ? _number : throw Wrong(JsKind.Number);

    public string AsString() => Kind == JsKind.String ? _text! : throw Wrong(JsKind.String);

    public bool TryGetProperty(string name, out JsValue? value)
    {
        if (_properties is not null)
        {
            foreach (var property in _properties)
            {
                if (string.Equals(property.Key, name, StringComparison.Ordinal))
                {
                    value = property.Value;
                    return true;
                }
            }
        }
        value = null;
        return false;
    }

    public override string ToString() => Kind.ToString();

    internal static JsValue FromNumber(double number) => new(JsKind.Number, number: number);

    internal static JsValue FromString(string text) => new(JsKind.String, text: text);

    internal static JsValue FromItems(JsValue[] items) => new(JsKind.Array, items: items);

    internal static JsValue FromProperties(KeyValuePair<string, JsValue>[] properties) =>
        new(JsKind.Object, properties: properties);

    private InvalidOperationException Wrong(JsKind wanted) => new($"the JSON value is {Kind}, not {wanted}");
}
