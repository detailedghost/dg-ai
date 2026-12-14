namespace Dg.Core.Daemon;

public static class EnvNames
{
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

    public static bool IsInjectionEnvName(string name)
    {
        ArgumentNullException.ThrowIfNull(name);
        foreach (var prefix in InjectionPrefixes)
        {
            if (name.Length >= prefix.Length && AsciiEqualsIgnoreCase(name.AsSpan(0, prefix.Length), prefix))
                return true;
        }
        foreach (var exact in InjectionNames)
        {
            if (AsciiEqualsIgnoreCase(name, exact))
                return true;
        }
        return false;
    }

    private static bool AsciiEqualsIgnoreCase(ReadOnlySpan<char> text, string upper)
    {
        if (text.Length != upper.Length)
            return false;
        for (var i = 0; i < text.Length; i++)
        {
            var c = text[i] is >= 'a' and <= 'z' ? (char)(text[i] - 32) : text[i];
            if (c != upper[i])
                return false;
        }
        return true;
    }
}
