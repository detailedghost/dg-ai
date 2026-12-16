using Dg.Core.Json;

namespace Dg.Daemon.Wire;

public static partial class ChatFormat
{
    internal static string? ManifestError(JsValue? value, string path)
    {
        if (value is not { Kind: JsKind.Array })
            return $"{path} must be an array";
        for (var index = 0; index < value.Items.Count; index++)
        {
            if (EntryError(value.Items[index], $"{path}[{index}]") is { } error)
                return error;
        }
        return null;
    }

    internal static string? SessionBootstrapError(JsValue? value)
    {
        if (WireCheck.Record(value, "session bootstrap") is { } error)
            return error;
        if (
            (WireCheck.Number(WireCheck.Get(value!, "port"), "session bootstrap.port")
                ?? WireCheck.Text(WireCheck.Get(value!, "sessionId"), "session bootstrap.sessionId", nonEmpty: true)
                ?? WireCheck.Text(WireCheck.Get(value!, "token"), "session bootstrap.token", nonEmpty: true)
                ?? WireCheck.Text(WireCheck.Get(value!, "agentIdentity"), "session bootstrap.agentIdentity", nonEmpty: true))
            is { } head
        )
            return head;
        return WireCheck.Get(value!, "friendlyName") is { } friendlyName
            ? WireCheck.Text(friendlyName, "session bootstrap.friendlyName", nonEmpty: true)
            : null;
    }

    internal static string? SessionAdoptError(JsValue? value)
    {
        if (WireCheck.Record(value, "session-adopt") is { } error)
            return error;
        if (WireCheck.Get(value!, "type") is not { Kind: JsKind.String } type || type.AsString() != "session-adopt")
            return "session-adopt.type must be \"session-adopt\"";
        var bootstrap = WireCheck.Get(value!, "bootstrap");
        if (SessionBootstrapError(bootstrap) is { } bootstrapError)
            return bootstrapError;
        if (WireCheck.Text(WireCheck.Get(bootstrap!, "daemonId"), "session-adopt.bootstrap.daemonId", nonEmpty: true) is { } daemonError)
            return daemonError;
        foreach (var field in (ReadOnlySpan<string>)["groupKey", "groupLabel"])
        {
            if (
                WireCheck.Get(bootstrap!, field) is { } held
                && WireCheck.Text(held, $"session-adopt.bootstrap.{field}", nonEmpty: true) is { } fieldError
            )
                return fieldError;
        }
        return null;
    }

    private static string? EntryError(JsValue? entry, string path)
    {
        if (WireCheck.Record(entry, path) is { } error)
            return error;
        if (WireCheck.Has(entry!, "command"))
            return $"{path} must declare argv, not a command string";
        if (WireCheck.Text(WireCheck.Get(entry!, "label"), $"{path}.label", nonEmpty: true) is { } labelError)
            return labelError;
        var parameters = WireCheck.Get(entry!, "params");
        if (parameters is not { Kind: JsKind.Array })
            return $"{path}.params must be an array";
        var names = new HashSet<string>(StringComparer.Ordinal);
        for (var i = 0; i < parameters.Items.Count; i++)
        {
            var param = parameters.Items[i];
            var paramPath = $"{path}.params[{i}]";
            if (
                (WireCheck.Record(param, paramPath)
                    ?? WireCheck.Text(WireCheck.Get(param, "name"), $"{paramPath}.name", nonEmpty: true)
                    ?? WireCheck.Text(WireCheck.Get(param, "type"), $"{paramPath}.type", nonEmpty: true))
                is { } paramError
            )
                return paramError;
            names.Add(WireCheck.Get(param, "name")!.AsString());
        }
        var argv = WireCheck.Get(entry!, "argv");
        if (argv is not { Kind: JsKind.Array })
            return $"{path}.argv must be an array";
        for (var i = 0; i < argv.Items.Count; i++)
        {
            if (ArgvError(argv.Items[i], $"{path}.argv[{i}]", names) is { } argvError)
                return argvError;
        }
        return null;
    }

    private static string? ArgvError(JsValue element, string path, HashSet<string> names)
    {
        if (WireCheck.Text(element, path) is { } error)
            return error;
        var text = element.AsString();
        if (WireScan.TryWholePlaceholder(text, out var whole))
            return names.Contains(whole) ? null : $"{path} references undeclared param \"{text}\"";
        var at = 0;
        while (at < text.Length)
        {
            if (WireScan.TryPlaceholder(text, at, out var end, out var name))
            {
                if (names.Contains(name))
                    return $"{path} embeds param placeholder \"{text[at..end]}\" within a larger element — a placeholder must occupy the WHOLE argv element";
                at = end;
            }
            else
                at++;
        }
        return null;
    }
}
