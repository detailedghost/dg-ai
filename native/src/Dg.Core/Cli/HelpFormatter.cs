using System.Text;

namespace Dg.Core.Cli;

/// <summary>Port of the commander 15 Help class formatHelp for a generated command tree.</summary>
public static class HelpFormatter
{
    private const int ItemIndent = 2;
    private const int SpacerWidth = 2;
    private const int MinWidthToWrap = 40;

    private static readonly CommandOption HelpOption = new("--help", "display help for command", Short: "-h");

    public static string Format(CommandNode node, int width)
    {
        ArgumentNullException.ThrowIfNull(node);
        var arguments = VisibleArguments(node);
        var options = VisibleOptions(node);
        var commands = VisibleCommands(node);
        var termWidth = TermWidth(arguments, options, commands);

        List<string> output = [$"Usage: {CommandUsage(node)}", ""];
        if (node.Description.Length > 0)
            output.AddRange([BoxWrap(node.Description, width), ""]);

        AddList(output, "Arguments:", arguments, argument => Item(argument.Name, termWidth, ArgumentDescription(argument), width));
        AddList(output, "Options:", options, option => Item(option.Flags, termWidth, OptionDescription(option), width));
        AddList(output, "Commands:", commands, command => Item(SubcommandTerm(command), termWidth, command.Description, width));
        return string.Join('\n', output);
    }

    internal static List<CommandOption> VisibleOptions(CommandNode node)
    {
        List<CommandOption> visible = [.. node.Options];
        var removeShort = node.FindOption(HelpOption.Short!) is not null;
        var removeLong = node.FindOption(HelpOption.Long) is not null;
        if (!removeShort && !removeLong)
            visible.Add(HelpOption);
        else if (!removeLong)
            visible.Add(HelpOption with { Short = null });
        return visible;
    }

    private static IReadOnlyList<CommandArgument> VisibleArguments(CommandNode node)
    {
        foreach (var argument in node.Arguments)
        {
            if (!string.IsNullOrEmpty(argument.Description))
                return node.Arguments;
        }
        return [];
    }

    private static List<CommandNode> VisibleCommands(CommandNode node)
    {
        List<CommandNode> visible = [];
        foreach (var command in node.Commands)
        {
            if (!command.Hidden)
                visible.Add(command);
        }
        return visible;
    }

    private static int TermWidth(IReadOnlyList<CommandArgument> arguments, List<CommandOption> options, List<CommandNode> commands)
    {
        var width = 0;
        foreach (var option in options)
            width = Math.Max(width, option.Flags.Length);
        foreach (var command in commands)
            width = Math.Max(width, SubcommandTerm(command).Length);
        foreach (var argument in arguments)
            width = Math.Max(width, argument.Name.Length);
        return width;
    }

    private static void AddList<T>(List<string> output, string heading, IReadOnlyList<T> items, Func<T, string> format)
    {
        if (items.Count == 0)
            return;
        output.Add(heading);
        foreach (var item in items)
            output.Add(format(item));
        output.Add("");
    }

    private static string CommandUsage(CommandNode node)
    {
        List<string> parts = ["[options]"];
        if (node.IsGroup)
            parts.Add("[command]");
        foreach (var argument in node.Arguments)
            parts.Add(argument.Term);
        return NameWithAlias(node.QualifiedName, node) + " " + string.Join(' ', parts);
    }

    private static string SubcommandTerm(CommandNode command)
    {
        var builder = new StringBuilder(NameWithAlias(command.Name, command));
        if (command.Options.Count > 0)
            builder.Append(" [options]");
        for (var index = 0; index < command.Arguments.Count; index++)
            builder.Append(' ').Append(command.Arguments[index].Term);
        return builder.ToString();
    }

    private static string NameWithAlias(string name, CommandNode node) => node.Aliases.Count > 0 ? name + "|" + node.Aliases[0] : name;

    private static string OptionDescription(CommandOption option)
    {
        if (option.Default is not { } value || !option.TakesValue)
            return option.Description;
        var extra = $"(default: {JsString(value)})";
        return option.Description.Length > 0 ? $"{option.Description} {extra}" : extra;
    }

    private static string ArgumentDescription(CommandArgument argument)
    {
        var description = argument.Description ?? "";
        List<string> extra = [];
        if (argument.Choices is { } choices)
        {
            var quoted = new string[choices.Count];
            for (var index = 0; index < quoted.Length; index++)
                quoted[index] = JsString(choices[index]);
            extra.Add($"choices: {string.Join(", ", quoted)}");
        }
        if (argument.Default is { } value)
            extra.Add($"default: {JsString(value)}");
        if (extra.Count == 0)
            return description;
        var joined = $"({string.Join(", ", extra)})";
        return description.Length > 0 ? $"{description} {joined}" : joined;
    }

    private static string Item(string term, int termWidth, string description, int helpWidth)
    {
        var indent = new string(' ', ItemIndent);
        if (description.Length == 0)
            return indent + term;
        var padded = term.PadRight(termWidth);
        var remaining = helpWidth - termWidth - SpacerWidth - ItemIndent;
        var formatted =
            remaining < MinWidthToWrap || Preformatted(description)
                ? description
                : BoxWrap(description, remaining).Replace("\n", "\n" + new string(' ', termWidth + SpacerWidth), StringComparison.Ordinal);
        return indent + padded + new string(' ', SpacerWidth) + formatted.Replace("\n", "\n" + indent, StringComparison.Ordinal);
    }

    private static bool Preformatted(string text)
    {
        for (var index = 0; index + 1 < text.Length; index++)
        {
            if (text[index] == '\n' && IsJsSpace(text[index + 1]) && text[index + 1] is not ('\r' or '\n'))
                return true;
        }
        return false;
    }

    private static string BoxWrap(string text, int width)
    {
        if (width < MinWidthToWrap)
            return text;
        List<string> wrapped = [];
        foreach (var line in text.Replace("\r\n", "\n", StringComparison.Ordinal).Split('\n'))
        {
            var chunks = Chunks(line);
            if (chunks.Count == 0)
            {
                wrapped.Add("");
                continue;
            }
            var current = new StringBuilder(chunks[0]);
            var currentWidth = chunks[0].Length;
            for (var index = 1; index < chunks.Count; index++)
            {
                var chunk = chunks[index];
                if (currentWidth + chunk.Length <= width)
                {
                    current.Append(chunk);
                    currentWidth += chunk.Length;
                    continue;
                }
                wrapped.Add(current.ToString());
                var next = TrimJsStart(chunk);
                current.Clear().Append(next);
                currentWidth = next.Length;
            }
            wrapped.Add(current.ToString());
        }
        return string.Join('\n', wrapped);
    }

    private static List<string> Chunks(string line)
    {
        List<string> chunks = [];
        var at = 0;
        while (at < line.Length)
        {
            var start = at;
            while (at < line.Length && IsJsSpace(line[at]))
                at++;
            if (at == line.Length)
                break;
            while (at < line.Length && !IsJsSpace(line[at]))
                at++;
            chunks.Add(line[start..at]);
        }
        return chunks;
    }

    private static string TrimJsStart(string text)
    {
        var at = 0;
        while (at < text.Length && IsJsSpace(text[at]))
            at++;
        return text[at..];
    }

    private static bool IsJsSpace(char c) => char.IsWhiteSpace(c) || c == '﻿';

    private static string JsString(string text)
    {
        var builder = new StringBuilder(text.Length + 2).Append('"');
        foreach (var c in text)
        {
            switch (c)
            {
                case '"':
                    builder.Append("\\\"");
                    break;
                case '\\':
                    builder.Append("\\\\");
                    break;
                case '\b':
                    builder.Append("\\b");
                    break;
                case '\f':
                    builder.Append("\\f");
                    break;
                case '\n':
                    builder.Append("\\n");
                    break;
                case '\r':
                    builder.Append("\\r");
                    break;
                case '\t':
                    builder.Append("\\t");
                    break;
                case < ' ':
                    builder.Append("\\u").Append(((int)c).ToString("x4", System.Globalization.CultureInfo.InvariantCulture));
                    break;
                default:
                    builder.Append(c);
                    break;
            }
        }
        return builder.Append('"').ToString();
    }
}
