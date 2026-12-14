using Dg.Core.Json;

namespace Dg.Daemon.Wire;

public static class WireAssert
{
    public static WireResult<string> RequireString(JsValue? value, string path, bool nonEmpty = false) =>
        WireCheck.Text(value, path, nonEmpty) is { } error
            ? WireResult<string>.Fail(error)
            : WireResult<string>.Ok(value!.AsString());

    public static WireResult<JsValue> RequireRecord(JsValue? value, string path) =>
        WireCheck.Record(value, path) is { } error ? WireResult<JsValue>.Fail(error) : WireResult<JsValue>.Ok(value!);

    public static WireResult<double> RequireFiniteNumber(JsValue? value, string path) =>
        WireCheck.Number(value, path) is { } error
            ? WireResult<double>.Fail(error)
            : WireResult<double>.Ok(value!.AsNumber());

    public static WireResult<string> RequireOneOf(JsValue? value, string path, IReadOnlyList<string> allowed)
    {
        ArgumentNullException.ThrowIfNull(allowed);
        return WireCheck.OneOf(value, path, allowed) is { } error
            ? WireResult<string>.Fail(error)
            : WireResult<string>.Ok(value!.AsString());
    }

    public static WireResult<IReadOnlyList<string>> RequireStringArray(JsValue? value, string path, bool nonEmpty = false)
    {
        if (value is not { Kind: JsKind.Array } || (nonEmpty && value.Items.Count == 0))
            return WireResult<IReadOnlyList<string>>.Fail($"{path} must be {(nonEmpty ? "a non-empty " : "an ")}array");
        var items = new string[value.Items.Count];
        for (var i = 0; i < items.Length; i++)
        {
            if (WireCheck.Text(value.Items[i], $"{path}[{i}]") is { } error)
                return WireResult<IReadOnlyList<string>>.Fail(error);
            items[i] = value.Items[i].AsString();
        }
        return WireResult<IReadOnlyList<string>>.Ok(items);
    }

    public static WireResult<JsValue> RequireStringRecord(JsValue? value, string path)
    {
        if (WireCheck.Record(value, path) is { } recordError)
            return WireResult<JsValue>.Fail(recordError);
        foreach (var property in value!.Properties)
        {
            if (WireCheck.Text(property.Value, $"{path}.{property.Key}") is { } error)
                return WireResult<JsValue>.Fail(error);
        }
        return WireResult<JsValue>.Ok(value);
    }
}
