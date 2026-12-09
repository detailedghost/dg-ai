using Dg.Core.Paths;

namespace Dg.Phone.Tests.Listener;

internal static class PidTestPaths
{
    public static DgPaths In(string root) =>
        DgPaths
            .Resolve(
                new DgPathSeams(
                    OperatingSystem.IsWindows() ? DgPlatform.Windows : DgPlatform.Linux,
                    root,
                    root,
                    new Dictionary<string, string?> { ["DG_HOME"] = root }
                )
            )
            .Value!;
}
