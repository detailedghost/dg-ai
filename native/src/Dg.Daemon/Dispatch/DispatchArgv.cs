using Dg.Core.Json;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Dispatch;

/// <summary>substituteArgv: a whole {name} element of a declared param becomes its string value, after one inserted "--".</summary>
public static class DispatchArgv
{
    public static WireResult<IReadOnlyList<string>> Substitute(JsValue entry, JsValue? parameters)
    {
        ArgumentNullException.ThrowIfNull(entry);
        var declared = new HashSet<string>(StringComparer.Ordinal);
        if (entry.TryGetProperty("params", out var named) && named is { Kind: JsKind.Array })
        {
            foreach (var param in named.Items)
            {
                if (param.TryGetProperty("name", out var name) && name is { Kind: JsKind.String })
                    declared.Add(name.AsString());
            }
        }
        var result = new List<string>();
        var separated = false;
        if (!entry.TryGetProperty("argv", out var argv) || argv is not { Kind: JsKind.Array })
            return WireResult<IReadOnlyList<string>>.Ok(result);
        foreach (var item in argv.Items)
        {
            var element = item.AsString();
            if (Placeholder(element) is not { } placeholder || !declared.Contains(placeholder))
            {
                result.Add(element);
                continue;
            }
            if (parameters is not { Kind: JsKind.Object } || !parameters.TryGetProperty(placeholder, out var raw) || raw is not { Kind: JsKind.String })
                return WireResult<IReadOnlyList<string>>.Fail($"param \"{placeholder}\" was not supplied as a string");
            var value = raw.AsString();
            if (value.StartsWith('-'))
                return WireResult<IReadOnlyList<string>>.Fail($"param \"{placeholder}\" begins with a dash — refusing to risk option injection");
            if (!separated)
            {
                result.Add("--");
                separated = true;
            }
            result.Add(value);
        }
        return WireResult<IReadOnlyList<string>>.Ok(result);
    }

    private static string? Placeholder(string element)
    {
        if (element.Length < 3 || element[0] != '{' || element[^1] != '}')
            return null;
        var name = element[1..^1];
        foreach (var c in name)
        {
            if (!(char.IsAsciiLetterOrDigit(c) || c == '_'))
                return null;
        }
        return name;
    }
}
