using System.Diagnostics.CodeAnalysis;

namespace Dg.Phone.Cli;

public sealed class PhoneVerbTable
{
    private readonly Dictionary<string, IPhoneVerb> _verbs = new(StringComparer.Ordinal);

    public void Add(string path, IPhoneVerb verb)
    {
        ArgumentException.ThrowIfNullOrEmpty(path);
        ArgumentNullException.ThrowIfNull(verb);
        _verbs.Add(path, verb);
    }

    public bool TryGet(string path, [NotNullWhen(true)] out IPhoneVerb? verb) => _verbs.TryGetValue(path, out verb);
}
