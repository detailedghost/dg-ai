namespace Dg.Daemon.Crypto;

public enum KeyMode
{
    File,
    Keychain,
    Auto,
}

public static class KeyModes
{
    public static KeyMode Parse(string? raw) =>
        raw switch
        {
            "file" => KeyMode.File,
            "keychain" => KeyMode.Keychain,
            _ => KeyMode.Auto,
        };
}
