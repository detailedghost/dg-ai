using Dg.Core.Paths;

namespace Dg.Core.Config;

public static class NativeGate
{
    public static bool IsEnabled(
        IReadOnlyDictionary<string, string?> env,
        string envVar,
        Func<DgToml, bool> pick
    )
    {
        ArgumentNullException.ThrowIfNull(env);
        ArgumentNullException.ThrowIfNull(pick);
        switch (env.GetValueOrDefault(envVar))
        {
            case "0":
                return false;
            case "1":
                return true;
        }

        var paths = DgPaths.Resolve(DgPathSeams.Current(env));
        if (!paths.IsOk)
            return false;
        var file = paths.Value!.ConfigTomlPath;
        if (!File.Exists(file))
            return true;

        string text;
        try
        {
            text = File.ReadAllText(file);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return false;
        }
        var loaded = DgConfig.Parse(text, file);
        return loaded.IsOk && pick(loaded.Value!);
    }
}
