using Dg.Core.Config;
using Dg.Core.Paths;

namespace Dg.Daemon.Gate;

/// <summary>Decides whether the credential move into dg.db may run: DG_DB_MIGRATE, then [db] migrate, then on. A value or file that does not parse is off.</summary>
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
            return true;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return false;
        }
        var loaded = DgConfig.Parse(text, file);
        return loaded.IsOk && loaded.Value!.DbMigrate;
    }
}
