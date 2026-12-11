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
}
