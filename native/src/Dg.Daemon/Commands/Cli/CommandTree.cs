using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Dg.Daemon.Commands.Cli;

public sealed record CommandArgument(
    string Name,
    bool Required,
    bool Variadic,
    IReadOnlyList<string>? Choices = null,
    string? Description = null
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

/// <summary>One command of the generated daemon command tree; <see cref="QualifiedName"/> holds the ancestor names.</summary>
public sealed record CommandNode(
    string Name,
    string QualifiedName,
    IReadOnlyList<string> Aliases,
    string Description,
    bool Hidden,
    IReadOnlyList<CommandArgument> Arguments,
    IReadOnlyList<CommandOption> Options,
    IReadOnlyList<CommandNode> Commands
)
{
    public const string HelpCommandName = "help";

    public bool IsGroup => Commands.Count > 0;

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

public static class DaemonCommandTree
{
    public const string ResourceName = "daemon-command-tree.json";

    public static CommandNode Load()
    {
        using var stream =
            typeof(DaemonCommandTree).Assembly.GetManifestResourceStream(ResourceName)
            ?? throw new InvalidOperationException($"embedded resource {ResourceName} is missing");
        var root =
            JsonSerializer.Deserialize(stream, CommandTreeJsonContext.Default.CommandNodeJson)
            ?? throw new InvalidOperationException($"embedded resource {ResourceName} is empty");
        return Build(root, "");
    }

    private static CommandNode Build(CommandNodeJson json, string prefix)
    {
        var qualified = prefix.Length == 0 ? json.Name : prefix + " " + json.Name;
        var children = new CommandNode[json.Commands.Count];
        for (var index = 0; index < children.Length; index++)
            children[index] = Build(json.Commands[index], qualified);
        return new CommandNode(json.Name, qualified, json.Aliases, json.Description, json.Hidden, json.Arguments, json.Options, children);
    }
}

internal sealed record CommandNodeJson(
    string Name,
    IReadOnlyList<string> Aliases,
    string Description,
    bool Hidden,
    IReadOnlyList<CommandArgument> Arguments,
    IReadOnlyList<CommandOption> Options,
    IReadOnlyList<CommandNodeJson> Commands
);

[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
[JsonSerializable(typeof(CommandNodeJson))]
internal sealed partial class CommandTreeJsonContext : JsonSerializerContext;
