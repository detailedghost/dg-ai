#pragma warning disable CA2255
using System.Runtime.CompilerServices;
using Dg.Core.Process;

namespace Dg.Parity.Tests.Daemon;

internal static class DgDbSetsidMode
{
    [ModuleInitializer]
    internal static void Dispatch()
    {
        if (SetsidWord.TryRun(Environment.GetCommandLineArgs().AsSpan(1)) is { } exit)
            Environment.Exit(exit);
    }
}
