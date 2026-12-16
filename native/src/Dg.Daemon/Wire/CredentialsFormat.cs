using System.Text;
using Dg.Core.Credentials;
using Dg.Core.Json;

namespace Dg.Daemon.Wire;

public sealed record CredentialGrantAuth(string Prefix, Secret Token)
{
    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("Prefix = ").Append(Prefix);
        return true;
    }
}

public sealed record CredentialExecBinding(string Name, string Env);

public sealed record CredentialExecSpec(
    IReadOnlyList<CredentialExecBinding> Bindings,
    IReadOnlyList<string> Argv,
    string Cwd,
    IReadOnlyList<KeyValuePair<string, string>> Env
)
{
    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("Bindings = ").Append(Bindings.Count).Append(", Argv = ").Append(Argv.Count);
        return true;
    }
}

public sealed record CredentialsCliRequest(string RequestId, string Operation)
{
    public string? Name { get; init; }

    public string? Prefix { get; init; }

    public Secret? Value { get; init; }

    public JsValue? Meta { get; init; }

    public CredentialGrantAuth? Grant { get; init; }

    public CredentialExecSpec? Exec { get; init; }

    public string? Purpose { get; init; }

    public IReadOnlyList<string>? Fields { get; init; }

    public Secret? Mac { get; init; }

    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("RequestId = ").Append(RequestId).Append(", Operation = ").Append(Operation);
        if (Name is not null)
            builder.Append(", Name = ").Append(Name);
        if (Prefix is not null)
            builder.Append(", Prefix = ").Append(Prefix);
        return true;
    }
}

public static class CredentialsFormat
{
    public const string RequestType = "cli-credentials-request";
    public const string ResultType = "cli-credentials-result";
    public const string ExecOutputType = "cli-credentials-exec-output";
    public const string SealedPrefix = "pw";
    public const string ApprovalKeyCredential = "dg/plugin-approval-key";
    public const string SecretPagePath = "/secret";
    public const string SecretIntakePath = "/secret-intake";
    public const string SecretCodeKey = "code";
    public const string SecretCodeHeader = "X-Dg-Secret-Code";
    public const int MaxValueBytes = PwExtCredentialFormat.CredentialMaxValueBytes;
    public const int ExecMaxBindings = 16;
    public const int ExecMaxArgs = 256;
    public const int ExecMaxBytes = 262_144;
    public const int ApprovalFieldMaxBytes = 8_192;

    private const char KelvinSign = (char)0x212A;
    private const char DottedCapitalI = (char)0x0130;
    private const char CombiningDotAbove = (char)0x0307;
    private const string RequestPath = "credentials CLI request";
    private const string ExecPath = "credentials CLI request.exec";
    private const string NameRule =
        "credential name must be 1 to 128 letters, digits, dots, underscores, slashes or hyphens, starting with a letter or digit";
    private const string PrefixRule =
        "credential grant prefix must be 1 to 64 letters, digits, dots, underscores or hyphens, starting with a letter or digit";

    private static readonly string[] RequestTypes = [RequestType];

    private static readonly string[] Operations =
    [
        "set", "get", "list", "delete", "grant", "revoke", "grant-list", "exec", "intake", "approval-sign", "approval-verify",
    ];

    private static readonly string[] Purposes = ["approval", "statcache"];

    public static IReadOnlyList<string> ReservedPrefixes { get; } = ["pw", "extension", "phone-friend", "phone-vault", "db", "dg"];

    private static readonly string[] InjectionPrefixes =
        ["LD_", "DYLD_", "_RLD", "MALLOC_", "BUN_", "PYTHON", "PERL5", "RUBY", "LUA_", "TCL", "R_PROFILE", "R_ENVIRON", "GIT_", "NPM_CONFIG_"];

    private static readonly string[] InjectionNames =
    [
        "GCONV_PATH", "NODE_OPTIONS", "NODE_PATH", "NODE_EXTRA_CA_CERTS", "PERLLIB", "BASH_ENV", "ENV", "ZDOTDIR", "PS4", "SHELLOPTS",
        "BASHOPTS", "PROMPT_COMMAND", "JAVA_TOOL_OPTIONS", "_JAVA_OPTIONS", "JDK_JAVA_OPTIONS", "CLASSPATH", "SSH_ASKPASS", "EDITOR",
        "VISUAL", "PAGER", "LESSOPEN", "PATH", "HOME", "XDG_CONFIG_HOME", "CURL_HOME", "CURL_CA_BUNDLE", "HTTP_PROXY", "HTTPS_PROXY",
        "ALL_PROXY", "NO_PROXY", "SSL_CERT_FILE", "SSL_CERT_DIR", "REQUESTS_CA_BUNDLE", "WGETRC", "GLIBC_TUNABLES", "OPENSSL_CONF",
        "OPENSSL_ENGINES", "SSLKEYLOGFILE", "NODE_TLS_REJECT_UNAUTHORIZED", "IFS", "HOSTALIASES", "LOCPATH", "NLSPATH",
    ];

    public static WireResult<CredentialsCliRequest> ValidateCliRequest(JsValue? value) =>
        RequestError(value) is { } error ? WireResult<CredentialsCliRequest>.Fail(error) : WireResult<CredentialsCliRequest>.Ok(Read(value!));

    public static WireResult<string> ValidateName(JsValue? value) =>
        value is { Kind: JsKind.String } ? ValidateName(value.AsString()) : WireResult<string>.Fail(NameRule);

    public static WireResult<string> ValidateName(string text)
    {
        ArgumentNullException.ThrowIfNull(text);
        var name = Fold(text);
        return WireScan.IsCredentialName(name) ? WireResult<string>.Ok(name) : WireResult<string>.Fail(NameRule);
    }

    public static bool IsValue(string value) => value.Length > 0 && Encoding.UTF8.GetByteCount(value) <= MaxValueBytes;

    public static WireResult<string> ValidateGrantPrefix(JsValue? value) =>
        value is { Kind: JsKind.String } ? ValidateGrantPrefix(value.AsString()) : WireResult<string>.Fail(PrefixRule);

    public static WireResult<string> ValidateGrantPrefix(string text)
    {
        ArgumentNullException.ThrowIfNull(text);
        var prefix = Fold(text);
        return IsGrantPrefix(prefix) ? WireResult<string>.Ok(prefix) : WireResult<string>.Fail(PrefixRule);
    }

    public static bool IsGrantPrefix(string text)
    {
        if (text.Length is < 1 or > 64 || !WireScan.IsLowerAlnum(text[0]))
            return false;
        for (var i = 1; i < text.Length; i++)
        {
            if (!WireScan.IsLowerAlnum(text[i]) && text[i] is not ('.' or '_' or '-'))
                return false;
        }
        return true;
    }

    public static bool NameInPrefix(string name, string prefix)
    {
        ArgumentNullException.ThrowIfNull(name);
        ArgumentNullException.ThrowIfNull(prefix);
        return JsLower(name).StartsWith(JsLower(prefix) + "/", StringComparison.Ordinal);
    }

    public static bool IsReservedPrefix(string prefix)
    {
        ArgumentNullException.ThrowIfNull(prefix);
        var lower = JsLower(prefix);
        for (var i = 0; i < ReservedPrefixes.Count; i++)
        {
            if (lower == ReservedPrefixes[i])
                return true;
        }
        return false;
    }

    public static bool IsSealed(string? name) => name is not null && NameInPrefix(name, SealedPrefix);

    public static bool IsApprovalKey(string? name) => name is not null && JsLower(name) == ApprovalKeyCredential;

    public static bool IsInjectionEnvName(string name)
    {
        ArgumentNullException.ThrowIfNull(name);
        foreach (var prefix in InjectionPrefixes)
        {
            if (name.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
                return true;
        }
        foreach (var exact in InjectionNames)
        {
            if (string.Equals(name, exact, StringComparison.OrdinalIgnoreCase))
                return true;
        }
        return false;
    }

    public static bool IsEnvName(string text)
    {
        if (text.Length is < 1 or > 128 || !(char.IsAsciiLetter(text[0]) || text[0] == '_'))
            return false;
        for (var i = 1; i < text.Length; i++)
        {
            if (!char.IsAsciiLetterOrDigit(text[i]) && text[i] != '_')
                return false;
        }
        return true;
    }

    public static int ApprovalFieldCount(string purpose) =>
        purpose switch
        {
            "approval" => 7,
            "statcache" => 3,
            _ => throw new ArgumentOutOfRangeException(nameof(purpose), purpose, "unknown approval purpose"),
        };

    public static List<string> FillSitesOf(JsValue meta)
    {
        ArgumentNullException.ThrowIfNull(meta);
        var sites = new List<string>();
        if (!meta.TryGetProperty("fillSites", out var held) || held is not { Kind: JsKind.String })
            return sites;
        foreach (var part in held.AsString().Split(','))
        {
            var site = JsWhiteSpace.Trim(part);
            if (site.Length > 0)
                sites.Add(site);
        }
        return sites;
    }

    public static bool IsMac(string text)
    {
        if (text.Length != 64)
            return false;
        foreach (var c in text)
        {
            if (c is not ((>= '0' and <= '9') or (>= 'a' and <= 'f')))
                return false;
        }
        return true;
    }

    internal static string Fold(string text)
    {
        var builder = new StringBuilder(text.Length);
        foreach (var c in text)
        {
            builder.Append(
                c switch
                {
                    >= 'A' and <= 'Z' => (char)(c + 32),
                    KelvinSign => 'k',
                    DottedCapitalI => 'i',
                    _ => c,
                }
            );
            if (c == DottedCapitalI)
                builder.Append(CombiningDotAbove);
        }
        return builder.ToString();
    }

    internal static string JsLowerCase(string text) => JsLower(text);

    private static string JsLower(string text)
    {
        var ascii = true;
        foreach (var c in text)
        {
            if (c >= (char)0x80 || c is >= 'A' and <= 'Z')
            {
                ascii = false;
                break;
            }
        }
        if (ascii)
            return text;
        var builder = new StringBuilder(text.Length);
        foreach (var c in text)
        {
            if (c < (char)0x80 || c is KelvinSign or DottedCapitalI)
                builder.Append(Fold(c.ToString()));
            else
                builder.Append(char.ToLowerInvariant(c));
        }
        return builder.ToString();
    }

    private static string[] FieldsOf(string operation) =>
        operation switch
        {
            "set" => ["name", "value", "meta"],
            "get" or "delete" => ["name"],
            "grant" or "revoke" => ["prefix"],
            "exec" => ["exec"],
            "intake" => ["name", "meta"],
            "approval-sign" => ["purpose", "fields"],
            "approval-verify" => ["purpose", "fields", "mac"],
            _ => [],
        };

    private static bool Allowed(string key, string[] fields)
    {
        if (key is "type" or "requestId" or "operation" or "protocolVersion" or "grant")
            return true;
        foreach (var field in fields)
        {
            if (field == key)
                return true;
        }
        return false;
    }

    private static string? RequestError(JsValue? value)
    {
        if (WireCheck.Record(value, RequestPath) is { } recordError)
            return recordError;
        var frame = value!;
        if (
            (WireCheck.OneOf(Get(frame, "type"), $"{RequestPath}.type", RequestTypes)
            ?? WireCheck.OneOf(Get(frame, "operation"), $"{RequestPath}.operation", Operations))
            is { } head
        )
            return head;
        var operation = Get(frame, "operation")!.AsString();
        var fields = FieldsOf(operation);
        foreach (var property in frame.Properties)
        {
            if (!Allowed(property.Key, fields))
                return $"{RequestPath}.{property.Key} is not supported";
        }
        if (
            Get(frame, "requestId") is not { Kind: JsKind.String } requestId
            || JsWhiteSpace.Trim(requestId.AsString()).Length == 0
            || Encoding.UTF8.GetByteCount(requestId.AsString()) > 128
        )
            return $"{RequestPath}.requestId must be a non-empty string of at most 128 bytes";
        if (Get(frame, "protocolVersion") is { } version && !(version.Kind == JsKind.Number && version.AsNumber() == 1))
            return $"{RequestPath}.protocolVersion must be 1";
        if (Get(frame, "grant") is { } grant && GrantError(grant) is { } grantError)
            return grantError;
        if (operation is "set" or "get" or "delete" or "intake" && !ValidateName(Get(frame, "name")).IsOk)
            return NameRule;
        if (operation is "grant" or "revoke" && !ValidateGrantPrefix(Get(frame, "prefix")).IsOk)
            return PrefixRule;
        if (operation == "set")
        {
            if (PwExtCredentialFormat.ValueTextError(Get(frame, "value")) is { } valueError)
                return valueError;
            if (PwExtCredentialFormat.MetaError(Get(frame, "meta")) is { } metaError)
                return metaError;
        }
        if (operation == "intake")
        {
            if (PwExtCredentialFormat.MetaError(Get(frame, "meta")) is { } metaError)
                return metaError;
            if (WireCheck.Has(Get(frame, "meta")!, "fillSites"))
                return $"{RequestPath}.meta.fillSites is set only with credentials set, by the person who stores the value";
        }
        if (operation == "exec" && ExecError(Get(frame, "exec")) is { } execError)
            return execError;
        return operation is "approval-sign" or "approval-verify" ? ApprovalError(frame, operation) : null;
    }

    private static string? GrantError(JsValue grant)
    {
        if (WireCheck.Record(grant, $"{RequestPath}.grant") is { } recordError)
            return recordError;
        foreach (var property in grant.Properties)
        {
            if (property.Key is not ("prefix" or "token"))
                return $"{RequestPath}.grant.{property.Key} is not supported";
        }
        if (!ValidateGrantPrefix(Get(grant, "prefix")).IsOk)
            return PrefixRule;
        return Get(grant, "token") is { Kind: JsKind.String } token && token.AsString().Length > 0 && Encoding.UTF8.GetByteCount(token.AsString()) <= 128
            ? null
            : $"{RequestPath}.grant.token must be a string of at most 128 bytes";
    }

    private static string? ExecError(JsValue? value)
    {
        if (WireCheck.Record(value, ExecPath) is { } recordError)
            return recordError;
        var exec = value!;
        foreach (var property in exec.Properties)
        {
            if (property.Key is not ("bindings" or "argv" or "cwd" or "env"))
                return $"{ExecPath}.{property.Key} is not supported";
        }
        if (Get(exec, "bindings") is not { Kind: JsKind.Array } bindings || bindings.Items.Count is 0 or > ExecMaxBindings)
            return $"{ExecPath}.bindings must hold 1 to {ExecMaxBindings} entries";
        var shrink = 0;
        foreach (var binding in bindings.Items)
        {
            if (WireCheck.Record(binding, $"{ExecPath}.bindings[]") is { } bindingError)
                return bindingError;
            var name = ValidateName(Get(binding, "name"));
            if (!name.IsOk)
                return NameRule;
            shrink += Encoding.UTF8.GetByteCount(Get(binding, "name")!.AsString()) - Encoding.UTF8.GetByteCount(name.Value);
            if (Get(binding, "env") is not { Kind: JsKind.String } env || !IsEnvName(env.AsString()))
                return $"{ExecPath}.bindings[].env must be an environment variable name";
        }
        if (Get(exec, "argv") is not { Kind: JsKind.Array } argv)
            return $"{ExecPath}.argv must be an array";
        for (var i = 0; i < argv.Items.Count; i++)
        {
            if (WireCheck.Text(argv.Items[i], $"{ExecPath}.argv[{i}]") is { } argError)
                return argError;
        }
        if (argv.Items.Count is 0 or > ExecMaxArgs)
            return $"{ExecPath}.argv must hold 1 to {ExecMaxArgs} arguments";
        if (WireCheck.Text(Get(exec, "cwd"), $"{ExecPath}.cwd", nonEmpty: true) is { } cwdError)
            return cwdError;
        if (!IsAbsolute(Get(exec, "cwd")!.AsString()))
            return $"{ExecPath}.cwd must be an absolute path";
        if (WireCheck.Record(Get(exec, "env"), $"{ExecPath}.env") is { } envError)
            return envError;
        foreach (var entry in Get(exec, "env")!.Properties)
        {
            if (!IsEnvName(entry.Key) || entry.Value.Kind != JsKind.String)
                return $"{ExecPath}.env must map names to strings";
        }
        return JsJson.ByteCount(exec) - shrink > ExecMaxBytes ? $"{ExecPath} exceeds {ExecMaxBytes} bytes" : null;
    }

    private static bool IsAbsolute(string cwd) =>
        cwd.StartsWith('/') || (cwd.Length >= 3 && char.IsAsciiLetter(cwd[0]) && cwd[1] == ':' && cwd[2] is '\\' or '/');

    private static string? ApprovalError(JsValue frame, string operation)
    {
        if (WireCheck.OneOf(Get(frame, "purpose"), $"{RequestPath}.purpose", Purposes) is { } purposeError)
            return purposeError;
        var purpose = Get(frame, "purpose")!.AsString();
        var count = ApprovalFieldCount(purpose);
        if (Get(frame, "fields") is not { Kind: JsKind.Array } fields || fields.Items.Count != count)
            return $"{RequestPath}.fields must hold exactly {count} strings for {purpose}";
        foreach (var field in fields.Items)
        {
            if (field.Kind != JsKind.String || field.AsString().Contains('\0', StringComparison.Ordinal) || Encoding.UTF8.GetByteCount(field.AsString()) > ApprovalFieldMaxBytes)
                return $"{RequestPath}.fields must hold strings with no NUL byte and at most {ApprovalFieldMaxBytes} bytes each";
        }
        return operation == "approval-verify" && !(Get(frame, "mac") is { Kind: JsKind.String } mac && IsMac(mac.AsString()))
            ? $"{RequestPath}.mac must be 64 lowercase hex characters"
            : null;
    }

    private static CredentialsCliRequest Read(JsValue frame)
    {
        var operation = Get(frame, "operation")!.AsString();
        return new CredentialsCliRequest(Get(frame, "requestId")!.AsString(), operation)
        {
            Name = operation is "set" or "get" or "delete" or "intake" ? ValidateName(Get(frame, "name")).Value : null,
            Prefix = operation is "grant" or "revoke" ? ValidateGrantPrefix(Get(frame, "prefix")).Value : null,
            Value = operation == "set" ? new Secret(Get(frame, "value")!.AsString()) : null,
            Meta = operation is "set" or "intake" ? Get(frame, "meta") : null,
            Grant = Get(frame, "grant") is { } grant
                ? new CredentialGrantAuth(ValidateGrantPrefix(Get(grant, "prefix")).Value, new Secret(Get(grant, "token")!.AsString()))
                : null,
            Exec = operation == "exec" ? ReadExec(Get(frame, "exec")!) : null,
            Purpose = operation is "approval-sign" or "approval-verify" ? Get(frame, "purpose")!.AsString() : null,
            Fields = operation is "approval-sign" or "approval-verify" ? Strings(Get(frame, "fields")!) : null,
            Mac = operation == "approval-verify" ? new Secret(Get(frame, "mac")!.AsString()) : null,
        };
    }

    private static CredentialExecSpec ReadExec(JsValue exec)
    {
        var bindings = Get(exec, "bindings")!.Items;
        var read = new CredentialExecBinding[bindings.Count];
        for (var i = 0; i < read.Length; i++)
            read[i] = new CredentialExecBinding(ValidateName(Get(bindings[i], "name")).Value, Get(bindings[i], "env")!.AsString());
        var env = Get(exec, "env")!.Properties;
        var pairs = new KeyValuePair<string, string>[env.Count];
        for (var i = 0; i < pairs.Length; i++)
            pairs[i] = new KeyValuePair<string, string>(env[i].Key, env[i].Value.AsString());
        return new CredentialExecSpec(read, Strings(Get(exec, "argv")!), Get(exec, "cwd")!.AsString(), pairs);
    }

    private static string[] Strings(JsValue array)
    {
        var items = new string[array.Items.Count];
        for (var i = 0; i < items.Length; i++)
            items[i] = array.Items[i].AsString();
        return items;
    }

    private static JsValue? Get(JsValue record, string name) => WireCheck.Get(record, name);
}
