using System.Buffers;
using System.Text;
using Dg.Core.Json;

namespace Dg.Daemon.Wire;

internal static class JsText
{
    public static bool IsWellFormed(string text)
    {
        for (var i = 0; i < text.Length; i++)
        {
            var c = text[i];
            if (char.IsHighSurrogate(c))
            {
                if (i + 1 >= text.Length || !char.IsLowSurrogate(text[i + 1]))
                    return false;
                i++;
            }
            else if (char.IsLowSurrogate(c))
                return false;
        }
        return true;
    }

    public static bool IsBlank(string text)
    {
        foreach (var c in text)
        {
            if (!JsWhiteSpace.Is(c))
                return false;
        }
        return true;
    }

    public static string NumberText(double value)
    {
        if (double.IsNaN(value))
            return "NaN";
        if (double.IsInfinity(value))
            return value > 0 ? "Infinity" : "-Infinity";
        var buffer = new ArrayBufferWriter<byte>(32);
        var writer = new JsJsonWriter(buffer);
        writer.Number(value);
        return Encoding.ASCII.GetString(buffer.WrittenSpan);
    }

    public const string NoDefaultValue = "No default value";

    public static bool TryToJsString(JsValue? value, out string text)
    {
        text = "";
        if (value is null)
        {
            text = "undefined";
            return true;
        }
        switch (value.Kind)
        {
            case JsKind.Null:
                text = "null";
                return true;
            case JsKind.Boolean:
                text = value.AsBoolean() ? "true" : "false";
                return true;
            case JsKind.Number:
                text = NumberText(value.AsNumber());
                return true;
            case JsKind.String:
                text = value.AsString();
                return true;
            case JsKind.Array:
                return TryJoinArray(value, out text);
            default:
                if (value.TryGetProperty("toString", out _))
                    return false;
                text = "[object Object]";
                return true;
        }
    }

    private static bool TryJoinArray(JsValue root, out string text)
    {
        text = "";
        var builder = new StringBuilder();
        var stack = new List<(JsValue Array, int Next)> { (root, 0) };
        while (stack.Count > 0)
        {
            var (array, next) = stack[^1];
            if (next >= array.Items.Count)
            {
                stack.RemoveAt(stack.Count - 1);
                continue;
            }
            stack[^1] = (array, next + 1);
            if (next > 0)
                builder.Append(',');
            var item = array.Items[next];
            switch (item.Kind)
            {
                case JsKind.Null:
                    break;
                case JsKind.Array:
                    stack.Add((item, 0));
                    break;
                default:
                    if (!TryToJsString(item, out var part))
                        return false;
                    builder.Append(part);
                    break;
            }
        }
        text = builder.ToString();
        return true;
    }
}
