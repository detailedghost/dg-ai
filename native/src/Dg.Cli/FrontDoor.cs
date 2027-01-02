using Dg.Core.Abstractions;
using Dg.Core.Errors;
using Dg.Core.Output;
using Dg.Core.Paths;
using Dg.Routing;

namespace Dg.Cli;

internal static class FrontDoor
{
    public static async ValueTask<int> RunAsync(string[] args, CancellationToken ct)
    {
        var env = ProcessEnvironment.Capture();
        if (!FrontGate.IsNative(env))
            return LaunchCore(args);

        if (CompositionRoot.BuildRoute(env).Resolve(args) is not Route.Native native)
            return LaunchCore(args);

        CoreHandoff.Begin();
        var exit = await RunNativeAsync(native.Command, native.Args, ct);
        return exit == ExitCodes.NotNative ? LaunchCore(args, CoreHandoff.Pending) : exit;
    }

    private static int LaunchCore(string[] args, IReadOnlyDictionary<string, string>? handoff = null) =>
        new CoreLauncher(CoreLauncher.DefaultPath()).Launch(args, handoff);

    internal static async ValueTask<int> RunNativeAsync(ICommand command, ReadOnlyMemory<string> args, CancellationToken ct)
    {
        try
        {
            return await command.RunAsync(args, ct);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or DgException)
        {
            OutputWriter.Err.WriteLine($"dg: {ex.Message}");
            OutputWriter.Err.Flush();
            return 1;
        }
    }
}
