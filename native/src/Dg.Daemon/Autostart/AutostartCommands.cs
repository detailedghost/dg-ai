using System.Globalization;

namespace Dg.Daemon.Autostart;

/// <summary>Port of managedRestartCommands, managedStopCommands and the remove commands of autostart.ts.</summary>
public static class AutostartCommands
{
    public static string SystemdUnitName(string name) => $"{name}.service";

    public static string LaunchdLabel(string name) => $"com.detailedghost.{name}";

    public static IReadOnlyList<string[]> ManagedRestart(AutostartKind kind, int uid, string name, string? unitPath)
    {
        ArgumentNullException.ThrowIfNull(name);
        switch (kind)
        {
            case AutostartKind.Systemd:
                return [["systemctl", "--user", "restart", SystemdUnitName(name)]];
            case AutostartKind.Launchd:
                string[] kickstart = ["launchctl", "kickstart", "-k", LaunchdTarget(uid, name)];
                if (name != "dg-daemon")
                    return [kickstart];
                if (string.IsNullOrEmpty(unitPath))
                    throw new InvalidOperationException("managedRestartCommands: launchd dg-daemon needs the plist path");
                return [["launchctl", "bootstrap", Gui(uid), unitPath], kickstart];
            default:
                return [["schtasks", "/End", "/TN", name], ["schtasks", "/Run", "/TN", name]];
        }
    }

    public static IReadOnlyList<string[]> ManagedStop(AutostartKind kind, int uid, string name) =>
        kind switch
        {
            AutostartKind.Systemd => [["systemctl", "--user", "stop", SystemdUnitName(name)]],
            AutostartKind.Launchd => [["launchctl", "bootout", LaunchdTarget(uid, name)]],
            _ => [["schtasks", "/End", "/TN", name]],
        };

    public static IReadOnlyList<string[]> Remove(AutostartKind kind, int uid, string name) =>
        kind switch
        {
            AutostartKind.Systemd => [["systemctl", "--user", "disable", "--now", SystemdUnitName(name)]],
            AutostartKind.Launchd => [["launchctl", "bootout", LaunchdTarget(uid, name)]],
            _ => [["schtasks", "/End", "/TN", name], ["schtasks", "/Delete", "/TN", name, "/F"]],
        };

    public static string Gui(int uid) => string.Create(CultureInfo.InvariantCulture, $"gui/{uid}");

    private static string LaunchdTarget(int uid, string name) => $"{Gui(uid)}/{LaunchdLabel(name)}";
}
