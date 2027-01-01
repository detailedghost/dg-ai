using Dg.Core.Abstractions;
using Dg.Core.Cli;
using Dg.Core.Output;
using Dg.Phone.Cli.Verbs;
using Dg.Phone.Listener;

namespace Dg.Phone.Cli;

public static class PhoneCommands
{
    public const string ResourceName = "phone-command-tree.json";
    public const string Word = "phone";

    public static ICommand[] Create(
        IReadOnlyDictionary<string, string?> env,
        OutputWriter output,
        OutputWriter error,
        string version
    )
    {
        ArgumentNullException.ThrowIfNull(env);
        ArgumentNullException.ThrowIfNull(output);
        ArgumentNullException.ThrowIfNull(error);
        ArgumentException.ThrowIfNullOrEmpty(version);
        var program = new Lazy<PhoneProgram>(() => new PhoneProgram(LoadTree, Verbs(), env, null, output, error, version));
        return [new PhoneWordCommand(Word, program), new PhoneWordCommand("agent " + Word, program)];
    }

    internal static CommandNode LoadTree()
    {
        using var stream =
            typeof(PhoneCommands).Assembly.GetManifestResourceStream(ResourceName)
            ?? throw new InvalidOperationException($"embedded resource {ResourceName} is missing");
        return CommandTreeReader.Read(stream, ResourceName);
    }

    internal static PhoneVerbTable Verbs()
    {
        var table = new PhoneVerbTable();
        table.Add("listen", new PhoneListenCommand());
        SendVerbs.Register(table);
        ReadVerbs.Register(table);
        PairVerbs.Register(table);
        SettingsVerbs.Register(table);
        RoomVerbs.Register(table);
        PingVerbs.Register(table);
        StatusVerbs.Register(table);
        LifecycleVerbs.Register(table);
        VaultVerbs.Register(table);
        LinkVerbs.Register(table);
        return table;
    }
}

internal sealed class PhoneWordCommand(string name, Lazy<PhoneProgram> program) : ICommand
{
    public string Name => name;

    public async ValueTask<int> RunAsync(ReadOnlyMemory<string> args, CancellationToken ct)
    {
        string[] argv = [PhoneCommands.Word, .. args.Span];
        return await program.Value.RunAsync(argv, ct).ConfigureAwait(false);
    }
}
