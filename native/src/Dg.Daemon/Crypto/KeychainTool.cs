using Dg.Core.Process;

namespace Dg.Daemon.Crypto;

internal static class KeychainTool
{
    private static readonly TimeSpan Timeout = TimeSpan.FromSeconds(60);

    public static void RefuseUnderTest(IReadOnlyDictionary<string, string?> env, string backend)
    {
        if (env.TryGetValue("NODE_ENV", out var mode) && mode == "test")
            throw new RealKeychainInTestException(backend);
    }

    public static CaptureResult Run(string program, IReadOnlyList<string> arguments, IReadOnlyDictionary<string, string?> env, string? stdin = null) =>
        Run(program, arguments, env, Timeout, stdin);

    public static CaptureResult Run(
        string program,
        IReadOnlyList<string> arguments,
        IReadOnlyDictionary<string, string?> env,
        TimeSpan timeout,
        string? stdin = null
    ) =>
        ProcessLauncher.Capture(
            new ProcessStart(program, arguments)
            {
                Environment = env,
                Stdin = stdin is null ? StdinMode.Null : StdinMode.Text,
                StdinText = stdin,
            },
            timeout
        );

    public static bool IsBase64Key(string text)
    {
        var end = text.Length;
        var padding = 0;
        while (end > 0 && text[end - 1] == '=' && padding < 2)
        {
            end--;
            padding++;
        }
        if (end < 1 || end > 512)
            return false;
        foreach (var c in text.AsSpan(0, end))
        {
            if (!char.IsAsciiLetterOrDigit(c) && c != '+' && c != '/')
                return false;
        }
        return true;
    }

    public static bool IsSecurityToken(string text)
    {
        if (text.Length == 0 || !char.IsAsciiLetterOrDigit(text[0]))
            return false;
        foreach (var c in text)
        {
            if (!char.IsAsciiLetterOrDigit(c) && c is not (':' or '.' or '_' or '-'))
                return false;
        }
        return true;
    }
}
