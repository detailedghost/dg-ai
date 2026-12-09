using Dg.Core.Abstractions;

namespace Dg.Routing;

public sealed class Route
{
    public abstract record ATarget;

    public sealed record Native(ICommand Command, ReadOnlyMemory<string> Args) : ATarget;

    public sealed record Core(string[] Argv) : ATarget;

    private readonly record struct Entry(string[] Words, ICommand Command);

    private readonly Dictionary<string, List<Entry>> _natives = new(StringComparer.Ordinal);

    public Route(IEnumerable<ICommand> natives)
    {
        ArgumentNullException.ThrowIfNull(natives);
        foreach (var command in natives)
        {
            var words = command.Name.Split(' ', StringSplitOptions.RemoveEmptyEntries);
            if (words.Length == 0)
            {
                continue;
            }
            if (!_natives.TryGetValue(words[0], out var list))
            {
                _natives[words[0]] = list = [];
            }
            var at = list.FindIndex(e => e.Words.Length < words.Length);
            list.Insert(at < 0 ? list.Count : at, new Entry(words, command));
        }
    }

    public ATarget Resolve(ReadOnlySpan<string> argv)
    {
        if (argv.Length > 0 && _natives.TryGetValue(argv[0], out var entries))
        {
            foreach (var entry in entries)
            {
                if (StartsWith(argv, entry.Words))
                {
                    return new Native(entry.Command, argv[entry.Words.Length..].ToArray());
                }
            }
        }
        return new Core(argv.ToArray());
    }

    private static bool StartsWith(ReadOnlySpan<string> argv, string[] words)
    {
        if (argv.Length < words.Length)
        {
            return false;
        }
        for (var i = 0; i < words.Length; i++)
        {
            if (!string.Equals(argv[i], words[i], StringComparison.Ordinal))
            {
                return false;
            }
        }
        return true;
    }
}
