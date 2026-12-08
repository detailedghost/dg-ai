using Dg.Phone.Hook;

namespace Dg.Phone.Listener;

public sealed record ListenArgs(HookTarget? Hook, string? DgHome)
{
    private const string OnMessage = "--on-message";
    private const string OnMessageTimeout = "--on-message-timeout";
    private const string DgHomeOption = "--dg-home";

    public static ListenArgs? Parse(ReadOnlySpan<string> args)
    {
        List<string>? command = null;
        string? timeout = null;
        string? home = null;
        var i = 0;
        while (i < args.Length)
        {
            switch (args[i])
            {
                case OnMessage when command is null:
                    command = [];
                    i++;
                    while (i < args.Length && !args[i].StartsWith('-'))
                        command.Add(args[i++]);
                    if (command.Count == 0)
                        return null;
                    break;
                case OnMessageTimeout when timeout is null && Value(args, i) is { } seconds:
                    timeout = seconds;
                    i += 2;
                    break;
                case DgHomeOption when home is null && Value(args, i) is { Length: > 0 } dir:
                    home = dir;
                    i += 2;
                    break;
                default:
                    return null;
            }
        }
        if (!OnMessageRetry.TryParseTimeoutSeconds(timeout ?? "30", out var parsed))
            return null;
        return new ListenArgs(
            command is null ? null : new HookTarget(command, OnMessageRetry.TimeoutMs(parsed)),
            home
        );
    }

    private static string? Value(ReadOnlySpan<string> args, int at) =>
        at + 1 < args.Length && !args[at + 1].StartsWith('-') ? args[at + 1] : null;
}
