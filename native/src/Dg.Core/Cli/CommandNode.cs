using System.Text;
using System.Text.Json.Serialization;

namespace Dg.Core.Cli;

public sealed record CommandArgument(
    string Name,
    bool Required,
    bool Variadic,
    IReadOnlyList<string>? Choices = null,
    string? Description = null,
    string? Default = null
)
{
    [JsonIgnore]
    public string Term => (Required ? "<" : "[") + Name + (Variadic ? "..." : "") + (Required ? ">" : "]");
}

public sealed record CommandOption(
    string Long,
    string Description,
    string? Short = null,
    string? ValueName = null,
    bool Repeatable = false,
    bool Negatable = false,
    string? Default = null
)
{
    [JsonIgnore]
    public bool TakesValue => ValueName is not null;

    [JsonIgnore]
    public bool Variadic => ValueName is not null && ValueName.EndsWith("...", StringComparison.Ordinal);

    [JsonIgnore]
    public string Flags => (Short is null ? "" : Short + ", ") + Long + (ValueName is null ? "" : " <" + ValueName + ">");

    [JsonIgnore]
    public string AttributeName => CamelCase(Long.AsSpan(2));

    public bool Is(string arg) => arg == Short || arg == Long;

    private static string CamelCase(ReadOnlySpan<char> name)
    {
        var builder = new StringBuilder(name.Length);
        var upper = false;
        foreach (var c in name)
        {
            if (c == '-')
            {
                upper = true;
                continue;
            }
            builder.Append(upper ? char.ToUpperInvariant(c) : c);
            upper = false;
        }
        return builder.ToString();
    }
}

/// <summary>One command of a generated command tree; <see cref="QualifiedName"/> holds the ancestor names.</summary>
public sealed record CommandNode(
    string Name,
    string QualifiedName,
    IReadOnlyList<string> Aliases,
    string Description,
    bool Hidden,
    IReadOnlyList<CommandArgument> Arguments,
    IReadOnlyList<CommandOption> Options,
    IReadOnlyList<CommandNode> Commands,
    bool HasAction = false
)
{
    public const string HelpCommandName = "help";

    public bool IsGroup => Commands.Count > 0;

    public bool HasHelpCommand
    {
        get
        {
            foreach (var child in Commands)
            {
                if (child.Name == HelpCommandName)
                    return true;
            }
            return false;
        }
    }

    public CommandNode? Find(IReadOnlyList<string> path)
    {
        ArgumentNullException.ThrowIfNull(path);
        var node = this;
        foreach (var word in path)
        {
            CommandNode? next = null;
            foreach (var child in node.Commands)
            {
                if (child.Name == word)
                {
                    next = child;
                    break;
                }
            }
            if (next is null)
                return null;
            node = next;
        }
        return node;
    }

    public CommandNode? FindCommand(string? name)
    {
        if (string.IsNullOrEmpty(name))
            return null;
        foreach (var child in Commands)
        {
            if (child.Name == HelpCommandName)
                continue;
            if (child.Name == name || child.Aliases.Contains(name))
                return child;
        }
        return null;
    }

    public CommandOption? FindOption(string arg)
    {
        foreach (var option in Options)
        {
            if (option.Is(arg))
                return option;
        }
        return null;
    }
}
