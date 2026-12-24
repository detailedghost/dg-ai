using Dg.Core.Config;
using Dg.Core.Paths;

namespace Dg.Daemon.Gate;

/// <summary>Decides whether the credential move into dg.db may run: DG_DB_MIGRATE, then [db] migrate, then on. A value or file that does not parse, or a config.toml that cannot be read or that sits behind a link to nothing, is off.</summary>
public static class DbMigrateGate
{
    public const string Variable = "DG_DB_MIGRATE";

    public static bool IsOn(DgPaths paths, IReadOnlyDictionary<string, string?> env)
    {
        ArgumentNullException.ThrowIfNull(paths);
        ArgumentNullException.ThrowIfNull(env);
        return env.GetValueOrDefault(Variable) is not null ? FromEnv(env) : FromFile(paths.ConfigTomlPath);
    }

    private static bool FromEnv(IReadOnlyDictionary<string, string?> env) =>
        new DgSettings(DgConfig.Parse("", "config.toml").GetOrThrow(), env).Bool("db.migrate", envVar: Variable) is { IsOk: true, Value: true };

    private static bool FromFile(string file)
    {
        string text;
        try
        {
            text = File.ReadAllText(file);
        }
        catch (Exception ex) when (ex is FileNotFoundException or DirectoryNotFoundException)
        {
            return !HasLinkToNothing(file);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return false;
        }
        var loaded = DgConfig.Parse(text, file);
        return loaded.IsOk && loaded.Value!.DbMigrate;
    }

    private static bool HasLinkToNothing(string file)
    {
        for (var probe = file; probe is not null; probe = Path.GetDirectoryName(probe))
        {
            var info = new FileInfo(probe);
            if (info.LinkTarget is not null)
                return !Directory.Exists(probe) && info.ResolveLinkTarget(returnFinalTarget: true) is not { Exists: true };
            if (info.Exists || Directory.Exists(probe))
                return false;
        }
        return false;
    }
}
