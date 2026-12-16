using System.Buffers;
using System.Globalization;
using System.Text;
using System.Text.Json;
using Dg.Core.Json;

namespace Dg.Daemon.Wire;

internal readonly record struct PwExtMember(string Key, int Start, int End);

internal ref struct RequestFields
{
    private const int LinearLimit = 8;

    private readonly JsValue? _record;
    private readonly ReadOnlySpan<byte> _json;
    private readonly bool _rest;
    private PwExtMember[]? _members;
    private int _count;

    public RequestFields(JsValue record, bool rest)
    {
        _record = record;
        _rest = rest;
    }

    private RequestFields(ReadOnlySpan<byte> json, bool rest)
    {
        _json = json;
        _rest = rest;
    }

    public static RequestFields Read(ReadOnlySpan<byte> json, bool rest)
    {
        var fields = new RequestFields(json, rest) { _members = ArrayPool<PwExtMember>.Shared.Rent(LinearLimit) };
        Dictionary<string, int>? index = null;
        var reader = PwExtJson.Reader(json);
        reader.Read();
        while (reader.Read() && reader.TokenType == JsonTokenType.PropertyName)
        {
            var keyStart = (int)reader.TokenStartIndex;
            var key = reader.ValueIsEscaped
                ? JsJson.Parse(json[keyStart..(keyStart + reader.ValueSpan.Length + 2)]).AsString()
                : Encoding.UTF8.GetString(reader.ValueSpan);
            reader.Read();
            var start = (int)reader.TokenStartIndex;
            reader.Skip();
            fields.Set(new PwExtMember(key, start, (int)reader.BytesConsumed), ref index);
        }
        fields.OrderIndexKeysFirst();
        return fields;
    }

    public readonly PwExtField this[string name] => _rest && name is "phiSites" or "step" ? default : Member(name);

    public readonly bool Has(string name) => this[name].Exists;

    public readonly PwExtField Member(string name)
    {
        if (_record is not null)
            return new PwExtField(WireCheck.Get(_record, name));
        foreach (var member in Members)
        {
            if (string.Equals(member.Key, name, StringComparison.Ordinal))
                return new PwExtField(_json[member.Start..member.End]);
        }
        return default;
    }

    public readonly int Count => _record?.Properties.Count ?? _count;

    public readonly string KeyAt(int index) => _record is not null ? _record.Properties[index].Key : Members[index].Key;

    public readonly PwExtField ValueAt(int index) =>
        _record is not null
            ? new PwExtField(_record.Properties[index].Value)
            : new PwExtField(_json[Members[index].Start..Members[index].End]);

    public readonly Range MemberRange(string name)
    {
        foreach (var member in Members)
        {
            if (string.Equals(member.Key, name, StringComparison.Ordinal))
                return member.Start..member.End;
        }
        return default;
    }

    public readonly string? FirstUnknown(IReadOnlyList<string> allowed) => FirstUnknown(null, allowed);

    public readonly string? FirstUnknown(string? also, IReadOnlyList<string> allowed)
    {
        if (_record is not null)
        {
            foreach (var property in _record.Properties)
            {
                if (IsUnknown(property.Key, also, allowed))
                    return property.Key;
            }
            return null;
        }
        foreach (var member in Members)
        {
            if (IsUnknown(member.Key, also, allowed))
                return member.Key;
        }
        return null;
    }

    public void Dispose()
    {
        if (_members is null)
            return;
        ArrayPool<PwExtMember>.Shared.Return(_members, clearArray: true);
        _members = null;
    }

    private readonly ReadOnlySpan<PwExtMember> Members => _members.AsSpan(0, _count);

    private readonly bool IsUnknown(string key, string? also, IReadOnlyList<string> allowed) =>
        !(_rest && key is "phiSites" or "step") && key != also && !Allowed(allowed, key);

    private void Set(PwExtMember member, ref Dictionary<string, int>? index)
    {
        var at = Find(member.Key, index);
        if (at >= 0)
        {
            _members![at] = _members[at] with { Start = member.Start, End = member.End };
            return;
        }
        if (_count == _members!.Length)
        {
            var grown = ArrayPool<PwExtMember>.Shared.Rent(_count * 2);
            _members.AsSpan(0, _count).CopyTo(grown);
            ArrayPool<PwExtMember>.Shared.Return(_members, clearArray: true);
            _members = grown;
        }
        _members[_count++] = member;
        if (index is not null)
            index[member.Key] = _count - 1;
        else if (_count > LinearLimit)
        {
            index = new Dictionary<string, int>(_count * 2, StringComparer.Ordinal);
            for (var i = 0; i < _count; i++)
                index[_members[i].Key] = i;
        }
    }

    private readonly int Find(string key, Dictionary<string, int>? index)
    {
        if (index is not null)
            return index.TryGetValue(key, out var found) ? found : -1;
        for (var i = 0; i < _count; i++)
        {
            if (string.Equals(_members![i].Key, key, StringComparison.Ordinal))
                return i;
        }
        return -1;
    }

    private readonly void OrderIndexKeysFirst()
    {
        var members = _members.AsSpan(0, _count);
        var integerLike = 0;
        foreach (var member in members)
        {
            if (IsArrayIndex(member.Key, out _))
                integerLike++;
        }
        if (integerLike == 0)
            return;
        var indexed = new (uint Index, PwExtMember Member)[integerLike];
        var others = new PwExtMember[members.Length - integerLike];
        var nextIndexed = 0;
        var nextOther = 0;
        foreach (var member in members)
        {
            if (IsArrayIndex(member.Key, out var number))
                indexed[nextIndexed++] = (number, member);
            else
                others[nextOther++] = member;
        }
        Array.Sort(indexed, static (a, b) => a.Index.CompareTo(b.Index));
        for (var i = 0; i < indexed.Length; i++)
            members[i] = indexed[i].Member;
        others.CopyTo(members[indexed.Length..]);
    }

    private static bool IsArrayIndex(string key, out uint number)
    {
        number = 0;
        if (key.Length is 0 or > 10 || key[0] is < '0' or > '9' || (key[0] == '0' && key.Length > 1))
            return false;
        ulong total = 0;
        foreach (var c in key)
        {
            if (c is < '0' or > '9')
                return false;
            total = total * 10 + (ulong)(c - '0');
        }
        if (total >= uint.MaxValue)
            return false;
        number = (uint)total;
        return true;
    }

    private static bool Allowed(IReadOnlyList<string> allowed, string key)
    {
        foreach (var item in allowed)
        {
            if (string.Equals(item, key, StringComparison.Ordinal))
                return true;
        }
        return false;
    }
}

public static partial class PwExtFormat
{
    private static string? ModuleError(string module, scoped RequestFields value, PwExtVerbTables tables) =>
        module switch
        {
            "navigation" => NavigationError(value, tables),
            "pointer" => PointerError(value, tables),
            "input" => InputError(value, tables),
            "page" => PageError(value, tables),
            "storage" => StorageError(value, tables),
            _ => $"{RequestPath}.verb is not a supported verb",
        };

    private static string? NavigationError(scoped RequestFields value, PwExtVerbTables tables)
    {
        const string path = "pw-ext navigation request";
        var verbs = tables.Verbs("navigation");
        var verbValue = value["verb"].Value;
        if (WireCheck.OneOf(verbValue, $"{path}.verb", verbs) is { } verbError)
            return verbError;
        var verb = verbValue!.AsString();
        if (value.FirstUnknown(tables.AllowedKeys("navigation", verb)) is { } unknown)
            return $"{path} has unknown field \"{unknown}\"";
        return value.Has("tabId") ? TabIdError(value["tabId"], path) : null;
    }

    private static string? PageError(scoped RequestFields value, PwExtVerbTables tables)
    {
        const string path = "pw-ext page request";
        var verbValue = value["verb"].Value;
        if (WireCheck.OneOf(verbValue, $"{path}.verb", tables.Verbs("page")) is { } verbError)
            return verbError;
        var verb = verbValue!.AsString();
        if (value.FirstUnknown(tables.AllowedKeys("page", verb)) is { } unknown)
            return $"{path} has unknown field \"{unknown}\"";
        if (verb == "tab-select")
            return TabIdError(value["tabId"], path);
        if (value.Has("tabId") && TabIdError(value["tabId"], path) is { } tabError)
            return tabError;
        if (verb == "eval")
        {
            var expression = value["expression"];
            if (TextError(expression, $"{path}.expression", nonEmpty: true) is { } expressionError)
                return expressionError;
            return expression.Stats().Utf8Bytes > tables.Constant("page", "EVAL_MAX_BYTES") ? $"{path}.expression is too long" : null;
        }
        return SizeError(value["width"], $"{path}.width", tables) ?? SizeError(value["height"], $"{path}.height", tables);
    }

    private static string? SizeError(scoped PwExtField value, string path, PwExtVerbTables tables)
    {
        var min = tables.Constant("page", "RESIZE_MIN");
        var max = tables.Constant("page", "RESIZE_MAX");
        return value.IsSafeInteger && value.Number >= min && value.Number <= max
            ? null
            : $"{path} must be a whole number between {Number(min)} and {Number(max)}";
    }

    private static string? PointerError(scoped RequestFields value, PwExtVerbTables tables)
    {
        var verbValue = value["verb"].Value;
        var verbs = tables.Verbs("pointer");
        if (verbValue is not { Kind: JsKind.String } || !Contains(verbs, verbValue.AsString()))
            return $"request.verb must be one of {string.Join(", ", verbs)}";
        var verb = verbValue.AsString();
        if (value.FirstUnknown(tables.AllowedKeys("pointer", verb)) is { } unknown)
            return $"request.{unknown} is not used by {verb}";
        if (value.Has("tabId") && TabIdError(value["tabId"], "request") is { } tabError)
            return tabError;
        if (value.Has("trusted") && !value["trusted"].IsTrue)
            return "request.trusted must be true when set";
        if (AtError(value, "request", tables) is { } atError)
            return atError;
        var max = tables.Constant("pointer", "POINTER_MAX_COORD");
        switch (verb)
        {
            case "hover" or "dblclick":
                return value.Has("at") ? null : PointerTargetError(value["target"], "request.target");
            case "drag":
                return PointerTargetError(value["target"], "request.target") ?? PointerTargetError(value["to"], "request.to");
            case "mousemove":
                return CoordError(value["x"], "request.x", 0, max) ?? CoordError(value["y"], "request.y", 0, max);
            case "mousedown" or "mouseup":
                var buttons = tables.Buttons();
                var button = value["button"].Value;
                return button is not null && (button.Kind != JsKind.String || !Contains(buttons, button.AsString()))
                    ? $"request.button must be one of {string.Join(", ", buttons)}"
                    : null;
            case "mousewheel":
                return CoordError(value["dx"], "request.dx", -max, max)
                    ?? CoordError(value["dy"], "request.dy", -max, max)
                    ?? (value.Has("target") ? PointerTargetError(value["target"], "request.target") : null);
            default:
                return null;
        }
    }

    private static string? AtError(scoped RequestFields request, string path, PwExtVerbTables tables)
    {
        var at = request["at"].Value;
        if (at is null)
            return null;
        if (!request["trusted"].IsTrue)
            return $"{path}.at needs trusted";
        if (request.Has("target"))
            return $"{path}.at takes no target";
        var max = tables.Constant("pointer", "POINTER_MAX_COORD");
        var bad = at.Kind != JsKind.Array || at.Items.Count != 2;
        for (var i = 0; !bad && i < at.Items.Count; i++)
            bad = !PwExtScan.IsFiniteNumber(at.Items[i]) || at.Items[i].AsNumber() < 0 || at.Items[i].AsNumber() > max;
        return bad ? $"{path}.at must be two numbers from 0 to {Number(max)}" : null;
    }

    private static string? PointerTargetError(scoped PwExtField value, string path)
    {
        if (TextError(value, path, nonEmpty: true) is { } error)
            return error;
        return value.Stats().Utf8Bytes > PwExtLimits.MaxTargetBytes ? $"{path} exceeds {PwExtLimits.MaxTargetBytes} bytes" : null;
    }

    private static string? CoordError(scoped PwExtField value, string path, long min, long max) =>
        value.IsFiniteNumber && value.Number >= min && value.Number <= max
            ? null
            : $"{path} must be a number from {Number(min)} to {Number(max)}";

    private static string? InputError(scoped RequestFields value, PwExtVerbTables tables)
    {
        const string path = "pw-ext input request";
        var verbValue = value["verb"].Value;
        if (verbValue is not { Kind: JsKind.String } || !Contains(tables.Verbs("input"), verbValue.AsString()))
            return $"{path}.verb is not an input verb";
        var verb = verbValue.AsString();
        if (value.FirstUnknown(tables.AllowedKeys("input", verb)) is { } unknown)
            return $"{path} has unknown field \"{unknown}\"";
        if (value.Has("tabId") && TabIdError(value["tabId"], path) is { } tabError)
            return tabError;
        switch (verb)
        {
            case "check" or "uncheck":
                return PointerTargetError(value["target"], $"{path}.target");
            case "type":
                var text = value["text"];
                if (TextError(text, $"{path}.text", nonEmpty: true) is { } textError)
                    return textError;
                if (text.Stats().Utf8Bytes > PwExtLimits.MaxValueBytes)
                    return $"{path}.text exceeds {PwExtLimits.MaxValueBytes} bytes";
                if (value.Has("submit") && !value["submit"].IsTrue)
                    return $"{path}.submit must be true when set";
                return value.Has("trusted") && !value["trusted"].IsTrue ? $"{path}.trusted must be true when set" : null;
            case "keydown" or "keyup":
                var key = value["key"];
                if (TextError(key, $"{path}.key", nonEmpty: true) is { } keyError)
                    return keyError;
                return KeyboardKeys.ParseKeyChord(key.Text) is { Modifiers.Count: 0 } ? null : $"{path}.key must be one key such as Shift or a";
            default:
                return null;
        }
    }

    private static string? StorageError(scoped RequestFields value, PwExtVerbTables tables)
    {
        const string path = "storage request";
        var verbValue = value["verb"].Value;
        if (verbValue is not { Kind: JsKind.String } || !Contains(tables.Verbs("storage"), verbValue.AsString()))
            return $"{path}.verb is not a supported verb";
        var verb = verbValue.AsString();
        var action = verb[(verb.LastIndexOf('-') + 1)..];
        if (value.FirstUnknown(tables.AllowedKeys("storage", verb)) is { } unknown)
            return $"{path}.{unknown} is not used by \"{verb}\"";
        if (value.Has("tabId") && TabIdError(value["tabId"], path) is { } tabError)
            return tabError;
        if (action == "clear")
        {
            if (value.Has("key"))
                return $"{path}.key is not used by \"{verb}\"";
        }
        else
        {
            var key = value["key"];
            if (TextError(key, $"{path}.key", nonEmpty: true) is { } keyError)
                return keyError;
            if (key.Stats().Length > PwExtLimits.MaxKeyChars)
                return $"{path}.key is too long";
        }
        if (action == "set")
        {
            var stored = value["value"];
            if (TextError(stored, $"{path}.value") is { } valueError)
                return valueError;
            return stored.Stats().Utf8Bytes > PwExtLimits.MaxValueBytes ? $"{path}.value is too long" : null;
        }
        return value.Has("value") ? $"{path}.value is not used by \"{verb}\"" : null;
    }

    internal static string? TextError(scoped PwExtField value, string path, bool nonEmpty = false)
    {
        if (value.IsString)
        {
            var stats = value.Stats();
            if (stats.WellFormed && (!nonEmpty || !stats.Blank))
                return null;
        }
        return nonEmpty ? $"{path} must be a non-empty string" : $"{path} must be string";
    }

    private static string? TabIdError(scoped PwExtField value, string path) =>
        value.IsSafeInteger && value.Number is >= 0 and <= PwExtLimits.MaxTabId ? null : $"{path}.tabId must be a non-negative integer";

    private static string Number(long value) => value.ToString(CultureInfo.InvariantCulture);
}
