using System.Text.Json;
using System.Text.Json.Serialization;

namespace Dg.Core.Cli;

public static class CommandTreeReader
{
    public static CommandNode Read(Stream stream, string name)
    {
        ArgumentNullException.ThrowIfNull(stream);
        var root =
            JsonSerializer.Deserialize(stream, CommandTreeJsonContext.Default.CommandNodeJson)
            ?? throw new InvalidOperationException($"command tree {name} is empty");
        return Build(root, "");
    }

    private static CommandNode Build(CommandNodeJson json, string prefix)
    {
        var qualified = prefix.Length == 0 ? json.Name : prefix + " " + json.Name;
        var children = new CommandNode[json.Commands.Count];
        for (var index = 0; index < children.Length; index++)
            children[index] = Build(json.Commands[index], qualified);
        return new CommandNode(json.Name, qualified, json.Aliases, json.Description, json.Hidden, json.Arguments, json.Options, children, json.Action);
    }
}

internal sealed record CommandNodeJson(
    string Name,
    IReadOnlyList<string> Aliases,
    string Description,
    bool Hidden,
    IReadOnlyList<CommandArgument> Arguments,
    IReadOnlyList<CommandOption> Options,
    IReadOnlyList<CommandNodeJson> Commands,
    bool Action = false
);

[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase, GenerationMode = JsonSourceGenerationMode.Metadata)]
[JsonSerializable(typeof(CommandNodeJson))]
internal sealed partial class CommandTreeJsonContext : JsonSerializerContext;
