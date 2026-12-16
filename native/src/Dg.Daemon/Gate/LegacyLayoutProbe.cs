using Dg.Core.Paths;

namespace Dg.Daemon.Gate;

public sealed record LegacyLayoutEntry(string Name, IReadOnlyList<string> Sources, string Target);

public static class LegacyLayoutProbe
{
    public static IReadOnlyList<LegacyLayoutEntry> Entries(DgPaths paths)
    {
        ArgumentNullException.ThrowIfNull(paths);
        var legacy = paths.LegacyHome;
        var memory = Path.Combine(paths.AgentsDir, "memory.db");
        return
        [
            Entry(legacy, "runtime", ["runtime"], paths.RuntimeDir),
            Entry(legacy, "lib", ["lib"], paths.LibDir),
            Entry(legacy, "skills", ["skills"], paths.SkillsDir),
            Entry(legacy, "browsers", ["browsers"], paths.BrowsersDir),
            Entry(legacy, "demo-narration", ["demo-narration"], Path.Combine(paths.DataDir, "demo-narration")),
            Entry(legacy, "sessions", ["agents/sessions"], paths.SessionsDir),
            Entry(legacy, "assets", ["agents/assets"], paths.AssetsDir),
            Entry(legacy, "memory", ["agents/memory.db", "agents/memory.db-wal", "agents/memory.db-shm"], memory),
            Entry(legacy, "personas", ["agents"], paths.PersonasDir),
            Entry(legacy, "daemon-logs", ["daemon/logs"], paths.LogDir),
            Entry(legacy, "daemon", ["daemon"], paths.DaemonDir),
            Entry(legacy, "grants", ["grants"], paths.GrantsDir),
            Entry(legacy, "phone", ["phone"], paths.PhoneRoot),
            Entry(legacy, "phone-friend", ["phone-friend"], paths.PhoneFriendRoot),
            Entry(legacy, "inbox", ["inbox"], Path.Combine(paths.StateDir, "inbox")),
            Entry(legacy, "browser-profiles", ["browser-profiles"], Path.Combine(paths.StateDir, "browser-profiles")),
            Entry(legacy, "demo-profile", ["demo-profile"], Path.Combine(paths.StateDir, "demo-profile")),
            Entry(
                legacy,
                "channel-review-config",
                ["channel-review/config.json"],
                Path.Combine(paths.ConfigDir, "channel-review", "config.json")
            ),
            Entry(legacy, "channel-review", ["channel-review"], Path.Combine(paths.StateDir, "channel-review")),
            Entry(legacy, "ssms-config", ["ssms/config.yaml"], Path.Combine(paths.ConfigDir, "ssms", "config.yaml")),
            Entry(legacy, "ssms", ["ssms"], Path.Combine(paths.StateDir, "ssms")),
            Entry(legacy, "proto", ["proto"], Path.Combine(paths.CacheDir, "proto")),
            Entry(legacy, "demos", ["demos"], Path.Combine(paths.CacheDir, "demos")),
            Entry(legacy, "config", ["config.json"], paths.ConfigPath),
            Entry(legacy, "cli-only", ["cli-only"], paths.CliOnlyMarker),
        ];
    }

    public static bool Exists(DgPaths paths)
    {
        foreach (var entry in Entries(paths))
        {
            if (Exists(entry))
                return true;
        }
        return false;
    }

    public static bool Exists(LegacyLayoutEntry entry)
    {
        ArgumentNullException.ThrowIfNull(entry);
        var target = Path.GetFullPath(entry.Target);
        foreach (var source in entry.Sources)
        {
            if (!string.Equals(Path.GetFullPath(source), target, StringComparison.Ordinal) && PathPresent(source))
                return true;
        }
        return false;
    }

    private static LegacyLayoutEntry Entry(string legacy, string name, string[] relative, string target)
    {
        var sources = new string[relative.Length];
        for (var index = 0; index < relative.Length; index++)
            sources[index] = Path.Combine(legacy, relative[index].Replace('/', Path.DirectorySeparatorChar));
        return new LegacyLayoutEntry(name, sources, target);
    }

    private static bool PathPresent(string path)
    {
        try
        {
            return Directory.Exists(path) || File.Exists(path) || new FileInfo(path).LinkTarget is not null;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return false;
        }
    }
}
