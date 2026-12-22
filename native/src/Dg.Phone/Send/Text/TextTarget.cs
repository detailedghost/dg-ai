using Dg.Phone.Receive;

namespace Dg.Phone.Send.Text;

internal static class TextTarget
{
    public static (string Target, string? Ext) Split(string value)
    {
        var slash = value.IndexOf('/', StringComparison.Ordinal);
        if (slash < 0)
            return (value, null);
        var target = value[..slash];
        var ext = Extension(value[(slash + 1)..], "an extension");
        if (target.StartsWith('#'))
            throw new TextException($"a #group goes to the whole machine; drop /{ext}");
        return (target, ext);
    }

    public static string? SelfExtension(string? flag, string? fromEnv)
    {
        if (flag is not null)
            return Extension(flag, "--as");
        return string.IsNullOrEmpty(fromEnv) ? null : Extension(fromEnv, "DG_PHONE_AS");
    }

    public static string NormalizeHandle(string value) => value.StartsWith('+') ? value[1..] : value;

    public static string ThreadHandle(string value)
    {
        if (!value.StartsWith('#'))
            throw new TextException($"a group handle must start with #, got \"{value}\"");
        if (!HandleRules.IsHandle(value[1..]))
            throw new TextException($"a group handle must be # then 1-32 lowercase letters, digits, or dashes, got \"{value}\"");
        return value;
    }

    private static string Extension(string value, string source) =>
        HandleRules.IsHandle(value)
            ? value
            : throw new TextException($"{source} must be 1-32 lowercase letters, digits, or dashes, got \"{value}\"");
}
