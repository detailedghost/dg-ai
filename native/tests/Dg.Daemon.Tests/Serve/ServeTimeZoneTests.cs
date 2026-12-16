using Dg.Core.Abstractions;

namespace Dg.Daemon.Tests.Serve;

public sealed class ServeTimeZoneTests
{
    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(30);

    [Fact]
    public async Task Serve_TzNamesAZoneThatTimeZoneInfoCannotFind_ReturnsNotNativeBeforeAnyStateChange()
    {
        await using var run = new ServeRun(tweak: env => env["TZ"] = "Nowhere/Not_A_Zone");

        var exit = await run.Exit.WaitAsync(Limit, TestContext.Current.CancellationToken);

        Assert.Equal(ExitCodes.NotNative, exit);
        Assert.Null(run.PidFileNow());
    }
}
