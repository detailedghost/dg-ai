using Tomlyn.Model;

namespace Dg.Core.Config;

public enum PwMode
{
    Auto,
    Ext,
    Local,
}

public static class PwModes
{
    public static string Wire(this PwMode mode) =>
        mode switch
        {
            PwMode.Ext => "ext",
            PwMode.Local => "local",
            _ => "auto",
        };
}

public enum TrayStyle
{
    Dg,
    System,
}

public static class TrayStyles
{
    public static string Wire(this TrayStyle style) => style == TrayStyle.System ? "system" : "dg";
}

public enum TrayMotion
{
    Full,
    Still,
}

public static class TrayMotions
{
    public static string Wire(this TrayMotion motion) => motion == TrayMotion.Still ? "still" : "full";
}

public sealed record PluginEntry(
    bool Enabled,
    bool AllowRemote,
    bool FailClosed,
    string? Source,
    TomlTable Settings
);

public sealed record DgToml(
    PwMode PwMode,
    IReadOnlyList<string> PwPhiSites,
    bool PwBlood,
    TrayStyle TrayStyle,
    TrayMotion TrayMotion,
    bool FrontEnabled,
    bool PhoneNative,
    bool DaemonNative,
    bool DbMigrate,
    IReadOnlyDictionary<string, IReadOnlyDictionary<string, string>> Hooks,
    bool InstallCliOnly,
    string? RefsDefaultRepo,
    IReadOnlyDictionary<string, string> RefsAliases,
    TomlTable Inbox,
    TomlTable Ssms,
    IReadOnlyDictionary<string, PluginEntry> Plugins,
    IReadOnlyDictionary<string, string> MetaMigrated
);
