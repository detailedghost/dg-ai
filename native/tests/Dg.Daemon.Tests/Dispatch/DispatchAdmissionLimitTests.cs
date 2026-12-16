using System.Runtime.Versioning;
using System.Text.Json.Nodes;
using Dg.Daemon.Dispatch;

namespace Dg.Daemon.Tests.Dispatch;

[UnsupportedOSPlatform("windows")]
public sealed class DispatchAdmissionLimitTests : IDisposable
{
    private readonly DispatchRig _rig;
    private readonly string _gate;
    private readonly string _slow;

    public DispatchAdmissionLimitTests()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "needs POSIX executables");
        _rig = new DispatchRig();
        _gate = Path.Combine(_rig.Root, "gate");
        _slow = _rig.Script("slow", $"while [ ! -f {_gate} ]; do sleep 0.05; done; echo done");
    }

    public void Dispose() => _rig.Dispose();

    private static string ErrorOf(System.Text.Json.JsonElement result) => result.GetProperty("error").GetString()!;

    private void Release() => File.WriteAllText(_gate, "");

    [Fact]
    public async Task Invoke_AtThePerSessionLimit_RefusesTheNextWithTheBunTextAndAdmitsAgainAfterARelease()
    {
        _rig.Publish(DispatchRig.Entry("Slow", _slow));
        _rig.Invoke("Slow");
        _rig.Invoke("Slow");
        Assert.True(await _rig.UntilAsync(() => _rig.Starts.Count == 2));

        _rig.Invoke("Slow");
        var refused = await _rig.ResultAsync();

        Assert.False(refused.GetProperty("ok").GetBoolean());
        Assert.Equal("too many concurrent invocations for this session (max 2)", ErrorOf(refused));
        Assert.Equal(2, _rig.Starts.Count);
        Release();
        Assert.True(await _rig.UntilAsync(() => _rig.Results().Count == 3));
        _rig.Invoke("Slow");
        var admitted = await _rig.ResultAsync(3);
        Assert.True(admitted.GetProperty("ok").GetBoolean());
        Assert.Equal(0, _rig.Rig.State.Dispatch.DaemonInFlight);
    }

    [Fact]
    public async Task Invoke_ManifestLimitBelowTheCeiling_IsTheLimitThatApplies()
    {
        _rig.Publish(DispatchRig.Entry("Slow", _slow, limits: new JsonObject { ["maxConcurrentPerSession"] = 1 }));
        _rig.Invoke("Slow");
        Assert.True(await _rig.UntilAsync(() => _rig.Starts.Count == 1));

        _rig.Invoke("Slow");
        var refused = await _rig.ResultAsync();

        Assert.Equal("too many concurrent invocations for this session (max 1)", ErrorOf(refused));
        Release();
    }

    [Fact]
    public async Task Invoke_AtTheDaemonWideCapSharedWithJobRuns_RefusesWithTheBunTextAndAdmitsAfterARelease()
    {
        _rig.Publish(DispatchRig.Entry("Slow", _slow));
        _rig.Rig.Patch(state => state with { Dispatch = state.Dispatch with { DaemonInFlight = DispatchLimits.MaxConcurrentDaemonWide } });

        _rig.Invoke("Slow");
        var refused = await _rig.ResultAsync();

        Assert.Equal("daemon is at capacity (max 8 concurrent invocations)", ErrorOf(refused));
        Assert.Empty(_rig.Starts);
        _rig.Rig.Patch(state => state with { Dispatch = DispatchAdmission.ReleaseDaemonWide(state.Dispatch) });
        Release();
        _rig.Invoke("Slow");
        Assert.True((await _rig.ResultAsync(1)).GetProperty("ok").GetBoolean());
    }

    [Fact]
    public async Task Invoke_OverThePerMinuteRateOfOneLabel_RefusesWithTheBunTextUntilTheWindowPasses()
    {
        var quick = _rig.Script("quick", "echo ok");
        _rig.Publish(DispatchRig.Entry("Quick", quick, limits: new JsonObject { ["maxInvocationsPerMinute"] = 2 }), DispatchRig.Entry("Other", quick));
        for (var i = 0; i < 2; i++)
        {
            _rig.Invoke("Quick");
            Assert.True((await _rig.ResultAsync(i)).GetProperty("ok").GetBoolean());
        }

        _rig.Invoke("Quick");
        var refused = await _rig.ResultAsync(2);
        _rig.Invoke("Other");
        var otherLabel = await _rig.ResultAsync(3);
        _rig.Cli.Advance(TimeSpan.FromSeconds(61));
        _rig.Invoke("Quick");
        var later = await _rig.ResultAsync(4);

        Assert.Equal("rate limit exceeded: more than 2 invocations per minute for \"Quick\"", ErrorOf(refused));
        Assert.True(otherLabel.GetProperty("ok").GetBoolean());
        Assert.True(later.GetProperty("ok").GetBoolean());
    }

    [Fact]
    public async Task Invoke_WhenInsertingTheInvocationRowFails_ReleasesTheAdmission()
    {
        var quick = _rig.Script("quick", "echo ok");
        _rig.Publish(DispatchRig.Entry("Quick", quick, limits: new JsonObject { ["maxConcurrentPerSession"] = 1 }));
        var failures = 0;
        _rig.Rig.FailStore = effect => effect.GetType().Name == "InsertCommandInvocation" && failures++ == 0;

        _rig.Invoke("Quick");
        Assert.True(await _rig.UntilAsync(() => _rig.Rig.Effects.Any(effect => effect.GetType().Name == "InsertCommandInvocation")));
        Assert.True(await _rig.UntilAsync(() => _rig.Rig.State.Dispatch.DaemonInFlight == 0));
        var before = _rig.Results().Count;
        _rig.Invoke("Quick");
        var next = await _rig.ResultAsync(before);

        Assert.True(next.GetProperty("ok").GetBoolean());
        Assert.Equal(0, _rig.Rig.State.Dispatch.DaemonInFlight);
    }
}
