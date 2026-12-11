namespace Dg.Daemon.Sessions;

public static class FriendlyNames
{
    public const int Pairs = 20;

    public static IReadOnlyList<string> Colors { get; } =
        [
            "amber", "azure", "beige", "black", "blue", "bronze", "brown", "coral",
            "crimson", "cyan", "denim", "emerald", "golden", "gray", "green", "indigo",
            "ivory", "jade", "khaki", "lemon", "lilac", "lime", "maroon", "mint",
            "navy", "olive", "orange", "peach", "pink", "plum", "purple", "red",
            "rose", "ruby", "russet", "sage", "scarlet", "silver", "tan", "teal",
            "violet", "white", "yellow", "ochre", "pearl", "cobalt", "copper", "sand",
        ];

    public static IReadOnlyList<string> Animals { get; } =
        [
            "badger", "beaver", "bison", "camel", "cobra", "condor", "coyote", "crane",
            "dingo", "dolphin", "eagle", "falcon", "ferret", "finch", "fox", "gecko",
            "gibbon", "heron", "hornet", "ibis", "jackal", "jaguar", "koala", "lemur",
            "lynx", "magpie", "marten", "moose", "newt", "ocelot", "orca", "otter",
            "owl", "panda", "parrot", "pelican", "puffin", "quail", "raven", "robin",
            "salmon", "seal", "sparrow", "stoat", "swan", "tiger", "walrus", "wolf",
        ];

    public static string Generate(IReadOnlySet<string> taken, IReadOnlyList<double> draws)
    {
        var next = 0;
        var name = Pick(draws, ref next);
        for (var attempt = 1; taken.Contains(name) && attempt < Pairs; attempt++)
            name = Pick(draws, ref next);
        if (!taken.Contains(name))
            return name;
        var suffix = 2;
        while (taken.Contains($"{name}-{suffix}"))
            suffix++;
        return $"{name}-{suffix}";
    }

    private static string Pick(IReadOnlyList<double> draws, ref int next)
    {
        var color = Colors[(int)(draws[next++] * Colors.Count)];
        var animal = Animals[(int)(draws[next++] * Animals.Count)];
        return $"{color}-{animal}";
    }
}
