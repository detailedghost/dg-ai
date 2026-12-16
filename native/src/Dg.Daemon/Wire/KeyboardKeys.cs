namespace Dg.Daemon.Wire;

public sealed record KeyChord(string Key, IReadOnlyList<string> Modifiers);

public static class KeyboardKeys
{
    public static IReadOnlyList<string> Modifiers { get; } = ["Shift", "Control", "Alt", "Meta", "ControlOrMeta"];

    private static readonly string[] Named =
    [
        "Enter",
        "Escape",
        "Tab",
        "Backspace",
        "Delete",
        "Insert",
        "Home",
        "End",
        "PageUp",
        "PageDown",
        "ArrowLeft",
        "ArrowRight",
        "ArrowUp",
        "ArrowDown",
        "Space",
        "Shift",
        "Control",
        "Alt",
        "Meta",
        "ControlOrMeta",
        "CapsLock",
        "F1",
        "F2",
        "F3",
        "F4",
        "F5",
        "F6",
        "F7",
        "F8",
        "F9",
        "F10",
        "F11",
        "F12",
    ];

    private static readonly Dictionary<string, string> ByLowercase = Lowercase();

    public static string NormalizeKey(string key)
    {
        ArgumentNullException.ThrowIfNull(key);
        var parts = key.Split('+');
        for (var i = 0; i < parts.Length; i++)
        {
            var part = parts[i];
            if (part.Length > 1 && !part.Contains('İ', StringComparison.Ordinal) && ByLowercase.TryGetValue(part.ToLowerInvariant(), out var named))
                parts[i] = named;
        }
        return string.Join('+', parts);
    }

    public static KeyChord? ParseKeyChord(string chord)
    {
        ArgumentNullException.ThrowIfNull(chord);
        if (chord.Length is 0 or > 64)
            return null;
        if (chord.EndsWith('+') && chord != "+" && !chord.EndsWith("++", StringComparison.Ordinal))
            return null;
        List<string> parts;
        if (chord.EndsWith('+'))
        {
            var head = chord[..^1].Split('+');
            parts = [.. head[..^1], "+"];
        }
        else
            parts = [.. chord.Split('+')];
        var key = parts[^1];
        parts.RemoveAt(parts.Count - 1);
        if (!(IsChordKey(key) || IsModifier(key) || IsOneCodePoint(key)))
            return null;
        var seen = new HashSet<string>(StringComparer.Ordinal) { key };
        foreach (var part in parts)
        {
            if (!IsModifier(part) || !seen.Add(part))
                return null;
        }
        return new KeyChord(key, parts);
    }

    private static bool IsModifier(string part)
    {
        foreach (var modifier in Modifiers)
        {
            if (string.Equals(modifier, part, StringComparison.Ordinal))
                return true;
        }
        return false;
    }

    private static bool IsChordKey(string key) => !IsModifier(key) && Array.IndexOf(Named, key) >= 0;

    private static bool IsOneCodePoint(string key) =>
        key.Length == 1 || (key.Length == 2 && char.IsSurrogatePair(key[0], key[1]));

    private static Dictionary<string, string> Lowercase()
    {
        var map = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var name in Named)
            map[name.ToLowerInvariant()] = name;
        return map;
    }
}
