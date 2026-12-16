#pragma warning disable CA2255
using System.Runtime.CompilerServices;
using Dg.Core.Paths;

namespace Dg.Tests.Shared;

internal static class RealTempDirectory
{
    [ModuleInitializer]
    internal static void Pin()
    {
        if (OperatingSystem.IsWindows())
            return;
        var temp = Path.GetTempPath();
        if (RealPath.Resolve(temp) is { } real && real != Path.TrimEndingDirectorySeparator(temp))
            Environment.SetEnvironmentVariable("TMPDIR", real);
    }
}
