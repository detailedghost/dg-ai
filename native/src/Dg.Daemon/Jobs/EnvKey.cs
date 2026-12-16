namespace Dg.Daemon.Jobs;

/// <summary>The ENV_KEY pattern of services/env-file.ts: ^[A-Za-z_][A-Za-z0-9_]*$.</summary>
public static class EnvKey
{
    public static bool Matches(string text)
    {
        ArgumentNullException.ThrowIfNull(text);
        if (text.Length == 0 || !(char.IsAsciiLetter(text[0]) || text[0] == '_'))
            return false;
        for (var i = 1; i < text.Length; i++)
        {
            if (!char.IsAsciiLetterOrDigit(text[i]) && text[i] != '_')
                return false;
        }
        return true;
    }
}
