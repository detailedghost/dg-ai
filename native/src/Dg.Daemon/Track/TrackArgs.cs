namespace Dg.Daemon.Track;

internal sealed class TrackArgs
{
    public string? Verb { get; set; }

    public List<string> Positionals { get; } = [];

    public string? State { get; set; }

    public string? Name { get; set; }

    public string? To { get; set; }

    public bool ToSet { get; set; }

    public string? Every { get; set; }

    public bool Json { get; set; }

    public bool DryRun { get; set; }

    public bool Force { get; set; }

    public bool Items { get; set; }

    public bool Help { get; set; }

    public string? Error { get; set; }

    public static TrackArgs Parse(string[] args)
    {
        var parsed = new TrackArgs();
        for (var index = 0; index < args.Length; index++)
        {
            var token = args[index];
            if (token is "--help" or "-h")
            {
                parsed.Help = true;
                continue;
            }
            if (token == "--")
            {
                for (var rest = index + 1; rest < args.Length; rest++)
                    parsed.Positionals.Add(args[rest]);
                break;
            }
            if (!token.StartsWith('-'))
            {
                parsed.Positionals.Add(token);
                continue;
            }
            var equals = token.IndexOf('=', StringComparison.Ordinal);
            var name = equals < 0 ? token : token[..equals];
            var inline = equals < 0 ? null : token[(equals + 1)..];
            switch (name)
            {
                case "--json":
                case "--dry-run":
                case "--force":
                case "--items":
                    if (inline is not null)
                        return parsed.Bad($"{name} takes no value");
                    parsed.SetFlag(name);
                    break;
                case "--state":
                case "--name":
                case "--every":
                    if (!Take(args, ref index, inline, out var value))
                        return parsed.Bad($"{name} needs a value");
                    if (string.IsNullOrWhiteSpace(value))
                        return parsed.Bad($"{name} needs a value");
                    if (!parsed.SetValue(name, value))
                        return parsed.Bad($"{name} was given twice");
                    break;
                case "--to":
                    if (parsed.ToSet)
                        return parsed.Bad("--to was given twice");
                    parsed.ToSet = true;
                    if (inline is not null)
                        parsed.To = inline;
                    else if (index + 1 < args.Length && !args[index + 1].StartsWith('-'))
                        parsed.To = args[++index];
                    if (parsed.To is not null && string.IsNullOrWhiteSpace(parsed.To))
                        return parsed.Bad("--to needs an identity");
                    break;
                default:
                    return parsed.Bad($"unknown option {name}");
            }
        }
        if (parsed.Positionals.Count > 0)
        {
            parsed.Verb = parsed.Positionals[0];
            parsed.Positionals.RemoveAt(0);
        }
        return parsed;
    }

    private TrackArgs Bad(string error)
    {
        Error = error;
        return this;
    }

    private void SetFlag(string name)
    {
        switch (name)
        {
            case "--json":
                Json = true;
                break;
            case "--dry-run":
                DryRun = true;
                break;
            case "--force":
                Force = true;
                break;
            case "--items":
                Items = true;
                break;
        }
    }

    private bool SetValue(string name, string value)
    {
        switch (name)
        {
            case "--state" when State is null:
                State = value;
                return true;
            case "--name" when Name is null:
                Name = value;
                return true;
            case "--every" when Every is null:
                Every = value;
                return true;
            default:
                return false;
        }
    }

    private static bool Take(string[] args, ref int index, string? inline, out string value)
    {
        if (inline is not null)
        {
            value = inline;
            return true;
        }
        if (index + 1 >= args.Length || args[index + 1].StartsWith('-'))
        {
            value = "";
            return false;
        }
        value = args[++index];
        return true;
    }
}
