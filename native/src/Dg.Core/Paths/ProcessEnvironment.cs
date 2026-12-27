using System.Collections;

namespace Dg.Core.Paths;

public static class ProcessEnvironment
{
    public static StringComparer Comparer { get; } = ComparerFor(OperatingSystem.IsWindows());

    public static StringComparer ComparerFor(bool windows) => windows ? StringComparer.OrdinalIgnoreCase : StringComparer.Ordinal;

    public static T? Get<T>(IReadOnlyDictionary<string, T> env, string name)
        where T : class? => Get(env, name, OperatingSystem.IsWindows());

    public static T? Get<T>(IReadOnlyDictionary<string, T> env, string name, bool windows)
        where T : class? => TryFind(env, name, windows, out var value) ? value : null;

    public static bool Has<T>(IReadOnlyDictionary<string, T> env, string name)
        where T : class? => Has(env, name, OperatingSystem.IsWindows());

    public static bool Has<T>(IReadOnlyDictionary<string, T> env, string name, bool windows)
        where T : class? => TryFind(env, name, windows, out _);

    private static bool TryFind<T>(IReadOnlyDictionary<string, T> env, string name, bool windows, out T? found)
        where T : class?
    {
        ArgumentNullException.ThrowIfNull(env);
        if (env.TryGetValue(name, out found))
            return true;
        if (windows)
        {
            foreach (var (key, value) in env)
            {
                if (string.Equals(key, name, StringComparison.OrdinalIgnoreCase))
                {
                    found = value;
                    return true;
                }
            }
        }
        found = null;
        return false;
    }

    public static Dictionary<string, string?> With(IReadOnlyDictionary<string, string?> env, string name, string value) =>
        With(env, name, value, OperatingSystem.IsWindows());

    public static Dictionary<string, string?> With(IReadOnlyDictionary<string, string?> env, string name, string value, bool windows)
    {
        ArgumentNullException.ThrowIfNull(env);
        return new(env, ComparerFor(windows)) { [name] = value };
    }

    public static Dictionary<string, string?> Capture()
    {
        var source = Environment.GetEnvironmentVariables();
        Dictionary<string, string?> env = new(source.Count, Comparer);
        IDictionaryEnumerator entries = source.GetEnumerator();
        while (entries.MoveNext())
            env[(string)entries.Key] = entries.Value as string;
        return env;
    }
}
