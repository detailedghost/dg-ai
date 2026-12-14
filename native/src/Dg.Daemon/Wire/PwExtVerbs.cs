using System.Text.Json;
using Dg.Core.Json;

namespace Dg.Daemon.Wire;

internal sealed record PwExtVerbModuleData
{
    public required string[] Verbs { get; init; }

    public required Dictionary<string, string[]> AllowedKeys { get; init; }

    public required Dictionary<string, JsValue> Constants { get; init; }
}

public sealed class PwExtVerbTables
{
    private readonly Dictionary<string, PwExtVerbModuleData> _modules;
    private readonly Dictionary<string, string> _moduleOfVerb;
    private readonly IReadOnlyList<string> _buttons;

    internal PwExtVerbTables(Dictionary<string, PwExtVerbModuleData> modules, IReadOnlyList<string> buttons)
    {
        _modules = modules;
        _buttons = buttons;
        _moduleOfVerb = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var module in PwExtVerbs.RouteOrder)
        {
            foreach (var verb in modules[module].Verbs)
                _moduleOfVerb.TryAdd(verb, module);
        }
    }

    public IReadOnlyList<string> Buttons() => _buttons;

    public IReadOnlyList<string> Verbs(string module) => _modules[module].Verbs;

    public IReadOnlyList<string> AllowedKeys(string module, string verb) =>
        _modules[module].AllowedKeys.TryGetValue(verb, out var keys) ? keys : [];

    public long Constant(string module, string name) => (long)_modules[module].Constants[name].AsNumber();

    public string? ModuleOf(string verb) => _moduleOfVerb.TryGetValue(verb, out var module) ? module : null;
}

public static class PwExtVerbs
{
    public const string ResourceName = "pw-ext-verbs.json";

    internal static readonly string[] RouteOrder = ["navigation", "pointer", "input", "page", "storage"];

    private static readonly (string Module, string Name)[] NumberConstants =
    [
        ("page", "EVAL_MAX_BYTES"),
        ("page", "RESIZE_MIN"),
        ("page", "RESIZE_MAX"),
        ("pointer", "POINTER_MAX_COORD"),
    ];

    private static readonly Lazy<WireResult<PwExtVerbTables>> Loaded = new(() => Parse(EmbeddedBytes()));

    public static WireResult<PwExtVerbTables> Load() => Loaded.Value;

    public static byte[] EmbeddedBytes()
    {
        using var stream = typeof(PwExtVerbs).Assembly.GetManifestResourceStream(ResourceName);
        if (stream is null)
            return [];
        using var buffer = new MemoryStream();
        stream.CopyTo(buffer);
        return buffer.ToArray();
    }

    public static WireResult<PwExtVerbTables> Parse(ReadOnlySpan<byte> utf8)
    {
        Dictionary<string, PwExtVerbModuleData>? modules;
        try
        {
            modules = JsonSerializer.Deserialize(utf8, WireJsonContext.Default.DictionaryStringPwExtVerbModuleData);
        }
        catch (Exception error) when (error is JsonException or NotSupportedException or InvalidOperationException or ArgumentException or FormatException)
        {
            return Fail($"is not valid: {error.Message}");
        }
        if (modules is null)
            return Fail("is not an object");
        foreach (var name in modules.Keys)
        {
            if (Array.IndexOf(RouteOrder, name) < 0)
                return Fail($"has an unknown module \"{name}\"");
        }
        foreach (var name in RouteOrder)
        {
            if (!modules.TryGetValue(name, out var module))
                return Fail($"has no {name} module");
            if (ModuleError(name, module) is { } error)
                return Fail(error);
        }
        foreach (var (module, name) in NumberConstants)
        {
            if (!modules[module].Constants.TryGetValue(name, out var value) || !PwExtScan.IsSafeInteger(value))
                return Fail($"{module}.constants.{name} must be an integer");
        }
        if (!modules["pointer"].Constants.TryGetValue("POINTER_BUTTONS", out var buttonList) || buttonList is not { Kind: JsKind.Array })
            return Fail("pointer.constants.POINTER_BUTTONS must be a list of strings");
        var buttons = new string[buttonList.Items.Count];
        for (var i = 0; i < buttons.Length; i++)
        {
            if (buttonList.Items[i] is not { Kind: JsKind.String } button)
                return Fail("pointer.constants.POINTER_BUTTONS must be a list of strings");
            buttons[i] = button.AsString();
        }
        return WireResult<PwExtVerbTables>.Ok(new PwExtVerbTables(modules, buttons));
    }

    private static string? ModuleError(string name, PwExtVerbModuleData? module)
    {
        if (module is null or { Verbs: null } or { AllowedKeys: null } or { Constants: null })
            return $"{name} must hold verbs, allowedKeys and constants";
        foreach (var verb in module.Verbs)
        {
            if (verb is null)
                return $"{name}.verbs must be a list of strings";
            if (!module.AllowedKeys.TryGetValue(verb, out var keys) || keys is null)
                return $"{name}.allowedKeys has no list for verb \"{verb}\"";
            foreach (var key in keys)
            {
                if (key is null)
                    return $"{name}.allowedKeys.{verb} must be a list of strings";
            }
        }
        foreach (var verb in module.AllowedKeys.Keys)
        {
            if (Array.IndexOf(module.Verbs, verb) < 0)
                return $"{name}.allowedKeys names \"{verb}\", which is not a verb of the module";
        }
        return null;
    }

    private static WireResult<PwExtVerbTables> Fail(string reason) => WireResult<PwExtVerbTables>.Fail($"{ResourceName} {reason}");
}
