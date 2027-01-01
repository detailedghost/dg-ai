using Dg.Core.Abstractions;
using Dg.Core.Config;
using Dg.Core.Errors;
using Dg.Core.Output;

namespace Dg.Config;

public sealed class ConfigSetCommand(
    IReadOnlyDictionary<string, string?> env,
    OutputWriter output,
    OutputWriter error
) : AConfigCommand(env, output, error)
{
    public override string Name => "config set";

    protected override int Run(string[] args)
    {
        if (args.Length is 0 or > 2 || HasOption(args))
            return ExitCodes.NotNative;
        var key = args[0];
        switch (ConfigKeys.Classify(key, out var known))
        {
            case KeyKind.Hook:
                return ExitCodes.NotNative;
            case KeyKind.Unknown:
                return Fail(
                    $"dg config: {key} is not a dg config key. Next: see docs/config.md for the keys, or run dg config edit."
                );
        }
        if (ConfigKeys.IsHeld(key))
            return Fail($"dg config: {key} cannot be set in this release. Next: update dg.");
        if (ConfigKeys.TurnsSendingOn(key))
            return Fail($"dg config: {key} turns sending on, so dg config set does not change it. Next: run dg config edit.");
        if (args.Length == 1)
            return Fail($"dg config: set needs a value. Next: run dg config set {key} <value>.");
        var value = known.Text ? args[1] : RawToml.ParseValue(args[1]);
        var location = Locate();
        if (!location.IsOk)
            return Fail(location.Error!);
        var file = location.Value!.File;
        if (ConfigRules.IsSecretKey(key) && value is string)
            return Fail(PlainSecret(file, 1, key));
        if (location.Value.WaitsForMigration)
            return ExitCodes.NotNative;
        return ConfigEditor.Set(file, key, _ => value) is { } refused ? Fail(refused) : 0;
    }

    private static DgError PlainSecret(string file, int line, string key) =>
        new(
            file,
            line,
            key,
            $"{key} must be a credential reference {{ credential = \"<name>\" }}, got a plain value.",
            $"store the value with dg credentials set <name>, then run dg config set {key} --credential <name>."
        );
}
