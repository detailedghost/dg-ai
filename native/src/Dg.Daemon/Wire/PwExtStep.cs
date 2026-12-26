using System.Globalization;
using System.Text;
using Dg.Core.Json;
using Dg.Core.Url;

namespace Dg.Daemon.Wire;

public static class PwExtStep
{
    public const int MaxStepChars = 80;

    private static readonly Dictionary<string, string> Phrases = new(StringComparer.Ordinal)
    {
        ["current"] = "Reading the page address",
        ["snapshot"] = "Reading the page",
        ["screenshot"] = "Taking a screenshot",
        ["selection"] = "Reading the selection",
        ["console"] = "Reading the console",
        ["tools"] = "Listing page tools",
        ["tabs"] = "Listing tabs",
        ["count"] = "Counting elements",
        ["network"] = "Reading network activity",
        ["storage"] = "Reading page storage",
        ["open"] = "Opening a page",
        ["click"] = "Clicking an element",
        ["fill"] = "Filling a field",
        ["press"] = "Pressing a key",
        ["upload"] = "Uploading a file",
        ["call"] = "Calling a page tool",
        ["new"] = "Opening a page",
        ["select"] = "Switching tab",
        ["close"] = "Closing a tab",
        ["unmask"] = "Showing hidden values",
        ["dialog"] = "Answering a dialog",
        ["fetch"] = "Fetching data from the page",
        ["credential"] = "Saving a credential",
        ["dg-site"] = "Asking the person",
        ["go-back"] = "Going back",
        ["go-forward"] = "Going forward",
        ["reload"] = "Reloading the page",
        ["hover"] = "Hovering over an element",
        ["dblclick"] = "Double-clicking an element",
        ["drag"] = "Dragging an element",
        ["mousedown"] = "Pressing the mouse button",
        ["mouseup"] = "Releasing the mouse button",
        ["mousemove"] = "Moving the pointer",
        ["mousewheel"] = "Scrolling",
        ["eval"] = "Running a page check",
        ["tab-select"] = "Switching tab",
        ["resize"] = "Resizing the window",
        ["check"] = "Ticking a box",
        ["uncheck"] = "Clearing a box",
        ["type"] = "Typing in a field",
        ["keydown"] = "Pressing a key",
        ["keyup"] = "Releasing a key",
        ["localstorage-set"] = "Writing page storage",
        ["localstorage-delete"] = "Writing page storage",
        ["localstorage-clear"] = "Clearing page storage",
        ["sessionstorage-set"] = "Writing page storage",
        ["sessionstorage-delete"] = "Writing page storage",
        ["sessionstorage-clear"] = "Clearing page storage",
        ["trusted"] = "Turning on real input",
        ["pick"] = "Choosing an option",
        ["webmcp-tools"] = "Listing page tools",
        ["webmcp-call"] = "Calling a page tool",
    };

    private static readonly Dictionary<string, (string Lead, string Fallback)> WithLabel = new(StringComparer.Ordinal)
    {
        ["click"] = ("Clicking", "an element"),
        ["dblclick"] = ("Double-clicking", "an element"),
        ["hover"] = ("Hovering over", "an element"),
        ["fill"] = ("Filling", "a field"),
        ["type"] = ("Typing in", "a field"),
        ["check"] = ("Ticking", "a box"),
        ["uncheck"] = ("Clearing", "a box"),
    };

    private static readonly string[] LabelCalls = ["getByText(", "getByLabel(", "getByPlaceholder(", "getByTitle(", "getByAltText("];

    public static WireResult<string> Step(ReadOnlySpan<byte> request)
    {
        if (!PwExtJson.IsValid(request))
            return WireResult<string>.Fail("pw-ext request is not valid JSON");
        var value = new PwExtField(request.Trim(" \t\n\r"u8));
        if (value.Kind != JsKind.Object)
            return Step(verbValue: null, default);
        using var fields = value.Fields(rest: false);
        return Step(fields["verb"].Value, fields);
    }

    private static WireResult<string> Step(JsValue? verbValue, scoped RequestFields request)
    {
        if (!PwExtScan.TryPropertyKey(verbValue, out var verb) || !Phrases.TryGetValue(verb, out var step))
            return WireResult<string>.Fail("pw-ext request.verb has no step phrase");
        var verbText = verbValue is { Kind: JsKind.String } ? verbValue.AsString() : null;
        if (WithLabel.TryGetValue(verb, out var labeled))
        {
            var label = Clean(LabelOf(request["target"].Value));
            step = $"{labeled.Lead} {(label.Length > 0 ? label : IsTruthy(request["at"].Value) ? "a point" : labeled.Fallback)}";
        }
        else if (verbText is "open" or "new")
        {
            if (HostOf(request["url"].Value) is { Length: > 0 } host)
                step = $"Opening {host}";
        }
        else if (verbText == "close" && IsTruthy(request["group"].Value))
            step = "Closing the tab group";
        return WireResult<string>.Ok(step.Length > MaxStepChars ? $"{step[..(MaxStepChars - 1)]}…" : step);
    }

    private static string LabelOf(JsValue? target)
    {
        if (target is null || target.Kind == JsKind.Null || !PwExtScan.TryPropertyKey(target, out var text))
            return string.Empty;
        foreach (var call in LabelCalls)
        {
            if (!text.StartsWith(call, StringComparison.Ordinal))
                continue;
            var at = call.Length;
            while (at < text.Length && JsWhiteSpace.Is(text[at]))
                at++;
            if (at >= text.Length || text[at] is not ('"' or '\''))
                return string.Empty;
            var close = text.IndexOf(text[at], at + 1);
            return close < 0 ? string.Empty : text[(at + 1)..close];
        }
        return string.Empty;
    }

    private static string Clean(string text)
    {
        var kept = new StringBuilder(text.Length);
        for (var i = 0; i < text.Length; i++)
        {
            if (char.IsSurrogatePair(text, i))
            {
                var category = CharUnicodeInfo.GetUnicodeCategory(char.ConvertToUtf32(text[i], text[i + 1]));
                if (category is not (UnicodeCategory.Control or UnicodeCategory.Format))
                    kept.Append(text, i, 2);
                i++;
                continue;
            }
            var single = char.IsSurrogate(text[i]) ? UnicodeCategory.Surrogate : CharUnicodeInfo.GetUnicodeCategory(text[i]);
            if (single is not (UnicodeCategory.Control or UnicodeCategory.Format))
                kept.Append(text[i]);
        }
        return JsWhiteSpace.Trim(PwExtScan.CollapseWhiteSpace(kept.ToString()));
    }

    private static string? HostOf(JsValue? url)
    {
        if (url is null || !PwExtScan.TryPropertyKey(url, out var text))
            return null;
        return WhatwgUrl.TryParse(text, out var parsed) ? parsed.Host : null;
    }

    private static bool IsTruthy(JsValue? value) =>
        value?.Kind switch
        {
            null or JsKind.Null => false,
            JsKind.Boolean => value.AsBoolean(),
            JsKind.Number => value.AsNumber() is var number && number != 0 && !double.IsNaN(number),
            JsKind.String => value.AsString().Length > 0,
            _ => true,
        };
}
