using Dg.Core.Config;
using Dg.Core.Paths;

namespace Dg.Daemon.Gate;

/// <summary>Decides whether the credential move into dg.db may run: DG_DB_MIGRATE, then [db] migrate, then off. A value or file that does not parse is off.</summary>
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
        try
        {
            if (!File.Exists(file))
                return false;
            var loaded = DgConfig.Parse(File.ReadAllText(file), file);
            return loaded.IsOk && loaded.Value!.DbMigrate;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return false;
        }
    }
}
