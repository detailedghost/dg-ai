namespace Dg.Core.Cli;

/// <summary>Port of the commander 15 parseOptions and _parseCommand walk over a generated command tree.</summary>
public static class CliParser
{
    private const string DoubleDash = "--";
    private const string HelpShort = "-h";
    private const string HelpLong = "--help";

    public static CliResult Parse(CommandNode root, IReadOnlyList<string> argv)
    {
        ArgumentNullException.ThrowIfNull(root);
        ArgumentNullException.ThrowIfNull(argv);
        List<CommandNode> chain = [root];
        List<string> operands = [];
        List<string> unknown = [.. argv];
        Dictionary<string, OptionValue> values = new(StringComparer.Ordinal);
        while (true)
        {
            var node = chain[^1];
            AddDefaults(node, values);
            var parsed = ParseOptions(chain, unknown, values);
            if (parsed.Error is { } missing)
                return new CliResult.UsageError(PathOf(chain), values, missing);
            operands.AddRange(parsed.Operands);
            unknown = parsed.Unknown;

            if (operands.Count > 0 && node.FindCommand(operands[0]) is { } child)
            {
                chain.Add(child);
                operands.RemoveAt(0);
                continue;
            }
            if (node.HasHelpCommand && operands.Count > 0 && operands[0] == CommandNode.HelpCommandName)
                return DispatchHelp(chain, values, operands.Count > 1 ? operands[1] : null);
            if (node.IsGroup && !node.HasAction && operands.Count + unknown.Count == 0)
                return Help(chain, values, toStderr: true);
            if (HelpFlagIn(unknown))
                return Help(chain, values, toStderr: false);

            if (!node.IsGroup || node.HasAction)
            {
                if (unknown.Count > 0)
                    return UnknownOption(chain, values, unknown[0]);
                return ProcessArguments(chain, operands, values, argv);
            }
            if (operands.Count > 0)
                return UnknownCommand(chain, values, operands[0]);
            if (unknown.Count > 0)
                return UnknownOption(chain, values, unknown[0]);
            return Help(chain, values, toStderr: true);
        }
    }

    private readonly record struct ParsedOptions(List<string> Operands, List<string> Unknown, string? Error);

    private static ParsedOptions ParseOptions(List<CommandNode> chain, List<string> args, Dictionary<string, OptionValue> values)
    {
        var node = chain[^1];
        List<string> operands = [];
        List<string> unknown = [];
        var dest = operands;
        string? activeGroup = null;
        CommandOption? variadic = null;
        var i = 0;
        while (i < args.Count || activeGroup is not null)
        {
            var arg = activeGroup ?? args[i++];
            activeGroup = null;

            if (arg == DoubleDash)
            {
                if (dest == unknown)
                    dest.Add(arg);
                for (; i < args.Count; i++)
                    dest.Add(args[i]);
                break;
            }

            if (variadic is not null && (!MaybeOption(arg) || NegativeNumber(chain, arg)))
            {
                Assign(values, variadic, arg);
                continue;
            }
            variadic = null;

            if (MaybeOption(arg) && node.FindOption(arg) is { } option)
            {
                if (option.TakesValue)
                {
                    if (i >= args.Count)
                        return new ParsedOptions(operands, unknown, $"error: option '{option.Flags}' argument missing");
                    Assign(values, option, args[i++]);
                    variadic = option.Variadic ? option : null;
                }
                else
                {
                    Assign(values, option, null);
                }
                continue;
            }

            if (arg.Length > 2 && arg[0] == '-' && arg[1] != '-' && node.FindOption("-" + arg[1]) is { } grouped)
            {
                if (grouped.TakesValue)
                {
                    Assign(values, grouped, arg[2..]);
                }
                else
                {
                    Assign(values, grouped, null);
                    activeGroup = "-" + arg[2..];
                }
                continue;
            }

            var equals = LongWithEquals(arg);
            if (equals > 0 && node.FindOption(arg[..equals]) is { TakesValue: true } valued)
            {
                Assign(values, valued, arg[(equals + 1)..]);
                continue;
            }

            if (dest == operands && MaybeOption(arg) && !(!node.IsGroup && NegativeNumber(chain, arg)))
                dest = unknown;
            dest.Add(arg);
        }
        return new ParsedOptions(operands, unknown, null);
    }

    private static void AddDefaults(CommandNode node, Dictionary<string, OptionValue> values)
    {
        foreach (var option in node.Options)
        {
            if (option.Default is { } value)
                values.TryAdd(option.AttributeName, new OptionValue(value, OptionValue.DefaultSource));
        }
    }

    private static void Assign(Dictionary<string, OptionValue> values, CommandOption option, string? value)
    {
        var key = option.AttributeName;
        if (value is null)
        {
            values[key] = new OptionValue(true, OptionValue.Cli);
            return;
        }
        if (!option.Repeatable && !option.Variadic)
        {
            values[key] = new OptionValue(value, OptionValue.Cli);
            return;
        }
        IReadOnlyList<string> collected = values.TryGetValue(key, out var old) && old.Value is IReadOnlyList<string> list
            ? [.. list, value]
            : [value];
        values[key] = new OptionValue(collected, OptionValue.Cli);
    }

    private static CliResult ProcessArguments(
        List<CommandNode> chain,
        List<string> args,
        Dictionary<string, OptionValue> values,
        IReadOnlyList<string> argv
    )
    {
        var node = chain[^1];
        var declared = node.Arguments;
        for (var index = 0; index < declared.Count; index++)
        {
            if (declared[index].Required && index >= args.Count)
                return new CliResult.UsageError(PathOf(chain), values, $"error: missing required argument '{declared[index].Name}'");
        }
        var variadicLast = declared.Count > 0 && declared[^1].Variadic;
        if (!variadicLast && args.Count > declared.Count)
        {
            var expected = declared.Count;
            var plural = expected == 1 ? "" : "s";
            return new CliResult.UsageError(
                PathOf(chain),
                values,
                $"error: too many arguments for '{node.Name}'. Expected {expected} argument{plural} but got {args.Count}: {string.Join(", ", args)}."
            );
        }
        for (var index = 0; index < declared.Count && index < args.Count; index++)
        {
            var argument = declared[index];
            if (argument.Choices is not { } choices)
                continue;
            var last = argument.Variadic ? args.Count : index + 1;
            for (var at = index; at < last; at++)
            {
                if (!choices.Contains(args[at]))
                {
                    return new CliResult.UsageError(
                        PathOf(chain),
                        values,
                        $"error: command-argument value '{args[at]}' is invalid for argument '{argument.Name}'. Allowed choices are {string.Join(", ", choices)}."
                    );
                }
            }
        }
        return new CliResult.Matched(PathOf(chain), [.. args], values, [.. argv], IndexOf(argv, DoubleDash));
    }

    private static CliResult DispatchHelp(List<CommandNode> chain, Dictionary<string, OptionValue> values, string? name)
    {
        if (string.IsNullOrEmpty(name))
            return Help(chain, values, toStderr: false);
        if (chain[^1].FindCommand(name) is { } child)
            return new CliResult.HelpRequested([.. PathOf(chain), child.Name], values, ToStderr: false);
        return Help(chain, values, toStderr: true);
    }

    private static CliResult.HelpRequested Help(List<CommandNode> chain, Dictionary<string, OptionValue> values, bool toStderr) =>
        new(PathOf(chain), values, toStderr);

    private static CliResult.UsageError UnknownOption(List<CommandNode> chain, Dictionary<string, OptionValue> values, string flag)
    {
        var suggestion = "";
        if (flag.StartsWith(DoubleDash, StringComparison.Ordinal))
        {
            List<string> candidates = [];
            for (var level = chain.Count - 1; level >= 0; level--)
            {
                foreach (var option in HelpFormatter.VisibleOptions(chain[level]))
                    candidates.Add(option.Long);
            }
            suggestion = Suggestions.Similar(flag, candidates);
        }
        return new CliResult.UsageError(PathOf(chain), values, $"error: unknown option '{flag}'{suggestion}");
    }

    private static CliResult.UsageError UnknownCommand(List<CommandNode> chain, Dictionary<string, OptionValue> values, string name)
    {
        List<string> candidates = [];
        foreach (var command in chain[^1].Commands)
        {
            if (command.Hidden)
                continue;
            candidates.Add(command.Name);
            if (command.Aliases.Count > 0)
                candidates.Add(command.Aliases[0]);
        }
        return new CliResult.UsageError(PathOf(chain), values, $"error: unknown command '{name}'{Suggestions.Similar(name, candidates)}");
    }

    private static bool HelpFlagIn(List<string> args)
    {
        foreach (var arg in args)
        {
            if (arg is HelpShort or HelpLong)
                return true;
        }
        return false;
    }

    private static bool MaybeOption(string arg) => arg.Length > 1 && arg[0] == '-';

    private static int LongWithEquals(string arg)
    {
        if (!arg.StartsWith(DoubleDash, StringComparison.Ordinal))
            return -1;
        var at = arg.IndexOf('=', 2);
        return at > 2 ? at : -1;
    }

    private static bool NegativeNumber(List<CommandNode> chain, string arg)
    {
        if (!IsNegativeNumber(arg))
            return false;
        foreach (var command in chain)
        {
            foreach (var option in command.Options)
            {
                if (option.Short is { Length: 2 } shortFlag && char.IsAsciiDigit(shortFlag[1]))
                    return false;
            }
        }
        return true;
    }

    private static bool IsNegativeNumber(string arg)
    {
        if (arg.Length < 2 || arg[0] != '-')
            return false;
        var at = 1;
        var integer = Digits(arg, ref at);
        var fraction = 0;
        if (at < arg.Length && arg[at] == '.')
        {
            at++;
            fraction = Digits(arg, ref at);
            if (fraction == 0)
                return false;
        }
        else if (integer == 0)
        {
            return false;
        }
        if (at < arg.Length && arg[at] is 'e' or 'E')
        {
            at++;
            if (at < arg.Length && arg[at] is '+' or '-')
                at++;
            if (Digits(arg, ref at) == 0)
                return false;
        }
        return at == arg.Length;
    }

    private static int Digits(string text, ref int at)
    {
        var start = at;
        while (at < text.Length && char.IsAsciiDigit(text[at]))
            at++;
        return at - start;
    }

    private static int IndexOf(IReadOnlyList<string> argv, string word)
    {
        for (var index = 0; index < argv.Count; index++)
        {
            if (argv[index] == word)
                return index;
        }
        return -1;
    }

    private static string[] PathOf(List<CommandNode> chain)
    {
        var path = new string[chain.Count - 1];
        for (var index = 1; index < chain.Count; index++)
            path[index - 1] = chain[index].Name;
        return path;
    }
}
