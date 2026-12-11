using System.Text;
using Dg.Core.Json;

namespace Dg.Daemon.Wire;

public sealed record CredentialRef(string Site, string Name);

public static class PwExtCredentialFormat
{
    public const string Prefix = "pw";
    public const int CredentialMaxValueBytes = 65_536;
    public const int CredentialMaxMetaBytes = 8_192;

    private const string InvalidSiteOrName = "credential site or name is not valid";
    private const string ValueRule = "credential value must be a non-empty string of at most 65536 bytes";
    private const int FillSitesMax = 8;

    public static IReadOnlyList<string> Sources { get; } = ["cookie", "header", "local", "session"];

    public static bool IsName(string text) => WireScan.IsPwName(text);

    public static bool IsSite(string text) => WireScan.IsSite(text);

    public static bool IsCredentialName(string text) => WireScan.IsCredentialName(text);

    public static WireResult<string> CredentialName(string site, string name) =>
        NameError(site, name) is { } error
            ? WireResult<string>.Fail(error)
            : WireResult<string>.Ok($"{Prefix}/{site}/{name}");

    public static WireResult<CredentialRef> ParseRef(string reference)
    {
        ArgumentNullException.ThrowIfNull(reference);
        var parts = reference.Split('/');
        if (parts.Length != 3 || parts[0] != Prefix)
            return WireResult<CredentialRef>.Fail("credential must be a stored name such as pw/example.org/login");
        return NameError(parts[1], parts[2]) is { } error
            ? WireResult<CredentialRef>.Fail(error)
            : WireResult<CredentialRef>.Ok(new CredentialRef(parts[1], parts[2]));
    }

    public static WireResult<JsValue> ValidateStore(JsValue value, string path) => Wrap(StoreError(value, path), value);

    public static WireResult<JsValue> ValidateStored(JsValue value, string path) => Wrap(StoredError(value, path), value);

    public static WireResult<JsValue> ValidateRead(JsValue value, string path) => Wrap(ReadError(value, path), value);

    public static WireResult<JsValue> ValidateValue(JsValue value, string path) => Wrap(ValueError(value, path), value);

    public static WireResult<JsValue> ValidateCredentialMeta(JsValue? value) => Wrap(MetaError(value), value);

    public static WireResult<string> ValidateCredentialValue(JsValue? value) =>
        ValueTextError(value) is { } error ? WireResult<string>.Fail(error) : WireResult<string>.Ok(value!.AsString());

    internal static string? StoreError(JsValue frame, string path)
    {
        if (
            (WireCheck.Text(Get(frame, "token"), $"{path}.token", nonEmpty: true)
            ?? WireCheck.Text(Get(frame, "requestId"), $"{path}.requestId", nonEmpty: true))
            is { } head
        )
            return head;
        if (Get(frame, "requestId")!.AsString().Length > 128)
            return $"{path}.requestId is too long";
        if (
            (WireCheck.Text(Get(frame, "site"), $"{path}.site", nonEmpty: true)
            ?? WireCheck.Text(Get(frame, "name"), $"{path}.name", nonEmpty: true)
            ?? NameError(Get(frame, "site")!.AsString(), Get(frame, "name")!.AsString())
            ?? (ValueTextError(Get(frame, "value")) is null ? null : $"{path}.value must be a non-empty string within the credential size limit")
            ?? WireCheck.Record(Get(frame, "meta"), $"{path}.meta")
            ?? MetaError(Get(frame, "meta")))
            is { } error
        )
            return error;
        return null;
    }

    internal static string? StoredError(JsValue frame, string path)
    {
        if (
            (WireCheck.Text(Get(frame, "requestId"), $"{path}.requestId", nonEmpty: true)
            ?? WireCheck.Bool(Get(frame, "ok"), $"{path}.ok"))
            is { } head
        )
            return head;
        if (Get(frame, "name") is { } name && WireCheck.Text(name, $"{path}.name") is { } nameError)
            return nameError;
        return Get(frame, "error") is { } held ? WireCheck.Text(held, $"{path}.error", nonEmpty: true) : null;
    }

    internal static string? ReadError(JsValue frame, string path)
    {
        if (
            (WireCheck.Text(Get(frame, "token"), $"{path}.token", nonEmpty: true)
            ?? WireCheck.Text(Get(frame, "requestId"), $"{path}.requestId", nonEmpty: true))
            is { } head
        )
            return head;
        if (Get(frame, "requestId")!.AsString().Length > 128)
            return $"{path}.requestId is too long";
        if (WireCheck.Text(Get(frame, "name"), $"{path}.name", nonEmpty: true) is { } nameError)
            return nameError;
        var parsed = ParseRef(Get(frame, "name")!.AsString());
        if (!parsed.IsOk)
            return parsed.Error;
        if (WireCheck.Text(Get(frame, "site"), $"{path}.site", nonEmpty: true) is { } siteError)
            return siteError;
        if (!WireScan.IsSite(Get(frame, "site")!.AsString()))
            return $"{path}.site must be a registrable domain such as example.org";
        var check = Get(frame, "check");
        return check is not null && !(check.Kind == JsKind.Boolean && check.AsBoolean())
            ? $"{path}.check must be true when set"
            : null;
    }

    internal static string? ValueError(JsValue frame, string path)
    {
        if (
            (WireCheck.Text(Get(frame, "requestId"), $"{path}.requestId", nonEmpty: true)
            ?? WireCheck.Bool(Get(frame, "ok"), $"{path}.ok"))
            is { } head
        )
            return head;
        var held = Get(frame, "value");
        var error = Get(frame, "error");
        if (Get(frame, "ok")!.AsBoolean())
        {
            if (error is not null)
                return $"{path} must hold no error when ok";
            var checkedMark = Get(frame, "checked");
            if (checkedMark is not null)
            {
                return checkedMark is { Kind: JsKind.Boolean } mark && mark.AsBoolean() && held is null
                    ? null
                    : $"{path} must hold either a value or a checked mark";
            }
            if (held is null)
                return $"{path} must hold a value when ok";
            return ValueTextError(held) is null ? null : $"{path}.value must be a non-empty string within the credential size limit";
        }
        if (held is not null)
            return $"{path} must not hold a value when not ok";
        return WireCheck.Text(error, $"{path}.error", nonEmpty: true);
    }

    internal static string? ValueTextError(JsValue? value) =>
        value is { Kind: JsKind.String } && value.AsString().Length != 0 && Encoding.UTF8.GetByteCount(value.AsString()) <= CredentialMaxValueBytes
            ? null
            : ValueRule;

    internal static string? MetaError(JsValue? value)
    {
        if (WireCheck.Record(value, "credential meta") is { } recordError)
            return recordError;
        if (SecretKeyError(value!, "credential meta") is { } secretError)
            return secretError;
        foreach (var key in (ReadOnlySpan<string>)["provider", "site", "createdBy", "note"])
        {
            if (Get(value!, key) is { } held && WireCheck.Text(held, $"credential meta.{key}") is { } keyError)
                return keyError;
        }
        if (Get(value!, "scopes") is { } scopes)
        {
            if (scopes.Kind != JsKind.Array)
                return "credential meta.scopes must be an array";
            for (var i = 0; i < scopes.Items.Count; i++)
            {
                if (WireCheck.Text(scopes.Items[i], $"credential meta.scopes[{i}]") is { } scopeError)
                    return scopeError;
            }
        }
        if (Get(value!, "fillSites") is { } fillSites && FillSitesError(fillSites) is { } fillError)
            return fillError;
        if (Get(value!, "expiresAt") is { } expiresAt)
        {
            if (WireCheck.Text(expiresAt, "credential meta.expiresAt") is { } textError)
                return textError;
            if (!JsDates.IsIsoParsable(expiresAt.AsString()))
                return "credential meta.expiresAt must be an ISO 8601 timestamp";
        }
        return JsJson.ByteCount(value!) > CredentialMaxMetaBytes
            ? $"credential meta exceeds {CredentialMaxMetaBytes} bytes"
            : null;
    }

    private static string? FillSitesError(JsValue value)
    {
        if (WireCheck.Text(value, "credential meta.fillSites", nonEmpty: true) is { } error)
            return error;
        var sites = value.AsString().Split(',');
        var valid = sites.Length <= FillSitesMax;
        for (var i = 0; valid && i < sites.Length; i++)
            valid = WireScan.IsSite(JsWhiteSpace.Trim(sites[i]));
        return valid
            ? null
            : $"credential meta.fillSites must list at most {FillSitesMax} lower-case registrable domains separated by commas";
    }

    private static string? NameError(string site, string name) =>
        WireScan.IsSite(site) && WireScan.IsPwName(name) && WireScan.IsCredentialName($"{Prefix}/{site}/{name}")
            ? null
            : InvalidSiteOrName;

    private static JsValue? Get(JsValue record, string name) => WireCheck.Get(record, name);

    private static WireResult<JsValue> Wrap(string? error, JsValue? value) =>
        error is null ? WireResult<JsValue>.Ok(value!) : WireResult<JsValue>.Fail(error);

    private static string? SecretKeyError(JsValue root, string rootPath)
    {
        var stack = new List<SecretFrame>();
        if (root.Kind is JsKind.Array or JsKind.Object)
            stack.Add(new SecretFrame(root, 0, -1, null));
        while (stack.Count > 0)
        {
            var top = stack[^1];
            var isArray = top.Node.Kind == JsKind.Array;
            var count = isArray ? top.Node.Items.Count : top.Node.Properties.Count;
            if (top.Next >= count)
            {
                stack.RemoveAt(stack.Count - 1);
                continue;
            }
            stack[^1] = top with { Next = top.Next + 1 };
            if (isArray)
            {
                var item = top.Node.Items[top.Next];
                if (item.Kind is JsKind.Array or JsKind.Object)
                    stack.Add(new SecretFrame(item, 0, top.Next, null));
                continue;
            }
            var property = top.Node.Properties[top.Next];
            if (LooksSecret(property.Key))
                return $"{PathOf(rootPath, stack)}.{property.Key} looks secret; store secrets only as the credential value";
            if (property.Value.Kind is JsKind.Array or JsKind.Object)
                stack.Add(new SecretFrame(property.Value, 0, -1, property.Key));
        }
        return null;
    }

    private static string PathOf(string rootPath, List<SecretFrame> stack)
    {
        var builder = new StringBuilder(rootPath);
        for (var i = 1; i < stack.Count; i++)
        {
            if (stack[i].Key is { } key)
                builder.Append('.').Append(key);
            else
                builder.Append('[').Append(stack[i].Index).Append(']');
        }
        return builder.ToString();
    }

    private static bool LooksSecret(string key) =>
        ContainsIgnoreCase(key, "value")
        || ContainsIgnoreCase(key, "secret")
        || ContainsIgnoreCase(key, "token")
        || ContainsIgnoreCase(key, "password");

    private static bool ContainsIgnoreCase(string text, string lowerWord)
    {
        for (var start = 0; start + lowerWord.Length <= text.Length; start++)
        {
            var matched = true;
            for (var i = 0; matched && i < lowerWord.Length; i++)
            {
                var c = text[start + i];
                if (c is >= 'A' and <= 'Z')
                    c = (char)(c + 32);
                matched = c == lowerWord[i];
            }
            if (matched)
                return true;
        }
        return false;
    }

    private readonly record struct SecretFrame(JsValue Node, int Next, int Index, string? Key);
}
