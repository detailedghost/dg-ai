using System.Collections;

namespace Dg.Core.Paths;

public static class ProcessEnvironment
{
    public static StringComparer Comparer { get; } = ComparerFor(OperatingSystem.IsWindows());

    public static StringComparer ComparerFor(bool windows) => windows ? StringComparer.OrdinalIgnoreCase : StringComparer.Ordinal;

    public static T? Get<T>(IReadOnlyDictionary<string, T> env, string name)
        where T : class? => Get(env, name, OperatingSystem.IsWindows());

    public static T? Get<T>(IReadOnlyDictionary<string, T> env, string name, bool windows)
        where T : class?
    {
        ArgumentNullException.ThrowIfNull(env);
        if (env.TryGetValue(name, out var exact))
            return exact;
        if (windows)
        {
            foreach (var (key, value) in env)
            {
                if (string.Equals(key, name, StringComparison.OrdinalIgnoreCase))
                    return value;
            }
        }
        return null;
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
