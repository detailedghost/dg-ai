using System.Diagnostics;
using Dg.Phone.Listener;
using Dg.Phone.Local;
using Dg.Phone.Nostr;
using Dg.Phone.Relay;
using Dg.Phone.Tests.Relay;

namespace Dg.Phone.Tests.Send.Text;

public sealed class TextVerbTests
{
    private static readonly byte[] PeerSecret = System.Security.Cryptography.SHA256.HashData("text:peer"u8);

    private static TextRig Rig()
    {
        var rig = new TextRig();
        rig.SetRelays("wss://own.example");
        rig.AddContact("velora", PeerSecret, "wss://a.example");
        return rig;
    }

    [Theory]
    [InlineData("--image", "x.png")]
    [InlineData("--vault", "n")]
    [InlineData("--phi")]
    public async Task Run_ImageVaultOrPhi_GivesNotNativeAndSendsNothing(params string[] option)
    {
        using var rig = Rig();
        var pool = new ScriptedPool(TimeProvider.System);

        var run = await rig.RunAsync(rig.Seams(pool), ["+velora", "hi", .. option]);

        Assert.Equal(-1, run.Exit);
        Assert.Equal("", run.Stdout + run.Stderr);
        Assert.Empty(pool.Published);
        Assert.Empty(rig.Rows());
    }

    [Fact]
    public async Task Run_DashReadsStdinAndDropsOneTrailingNewline()
    {
        using var rig = Rig();
        var pool = new ScriptedPool(TimeProvider.System);

        var run = await rig.RunAsync(rig.Seams(pool, stdin: _ => ValueTask.FromResult<string?>("from stdin\n\n")), "+velora", "-");

        Assert.Equal(0, run.Exit);
        Assert.Contains("\"text\":\"from stdin\\n\"", Assert.Single(rig.Rows()));
    }

    [Fact]
    public async Task Run_PendingKeyCheckpoint_IsRetriedBeforeTheKeyLoads()
    {
        using var rig = Rig();
        rig.Db.SetJson("key_checkpoint_pending", "\"g1\"");
        var pool = new ScriptedPool(TimeProvider.System);

        var run = await rig.RunAsync(rig.Seams(pool), "+velora", "hi");

        Assert.Equal(0, run.Exit);
        Assert.Null(rig.Db.GetJson("key_checkpoint_pending"));
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("\n")]
    public async Task Run_EmptyStdin_FailsWithTheBunMessageAndSendsNothing(string? stdin)
    {
        using var rig = Rig();
        var pool = new ScriptedPool(TimeProvider.System);

        var run = await rig.RunAsync(rig.Seams(pool, stdin: _ => ValueTask.FromResult(stdin)), "+velora", "-");

        Assert.Equal(1, run.Exit);
        Assert.Equal("dg agent: message text is empty\n", run.Stderr);
        Assert.Empty(pool.Published);
    }

    [Fact]
    public async Task Run_EmptyTextArgument_FailsWithTheBunMessage()
    {
        using var rig = Rig();

        var run = await rig.RunAsync(rig.Seams(new ScriptedPool(TimeProvider.System)), "+velora", "");

        Assert.Equal("dg agent: message text is empty\n", run.Stderr);
    }

    [Theory]
    [InlineData("+velora/BAD", "an extension must be 1-32 lowercase letters, digits, or dashes, got \"BAD\"")]
    [InlineData("#ops/x", "a #group goes to the whole machine; drop /x")]
    [InlineData("#Ops", "a group handle must be # then 1-32 lowercase letters, digits, or dashes, got \"#Ops\"")]
    public async Task Run_BadTarget_FailsWithTheBunMessage(string target, string message)
    {
        using var rig = Rig();

        var run = await rig.RunAsync(rig.Seams(new ScriptedPool(TimeProvider.System)), target, "hi");

        Assert.Equal(1, run.Exit);
        Assert.Equal($"dg agent: {message}\n", run.Stderr);
    }

    [Fact]
    public async Task Run_BadAsFlag_FailsWithTheBunMessage()
    {
        using var rig = Rig();

        var run = await rig.RunAsync(rig.Seams(new ScriptedPool(TimeProvider.System)), "--as", "Bad Name", "+velora", "hi");

        Assert.Equal("dg agent: --as must be 1-32 lowercase letters, digits, or dashes, got \"Bad Name\"\n", run.Stderr);
    }

    [Fact]
    public async Task Run_PhoneAsEnvironment_TagsTheRowAndTheRumor()
    {
        using var rig = Rig();
        rig.Env["DG_PHONE_AS"] = "kit";
        var pool = new ScriptedPool(TimeProvider.System);

        var run = await rig.RunAsync(rig.Seams(pool), "+velora/merc", "hi");

        Assert.Equal(0, run.Exit);
        Assert.StartsWith("{\"handle\":\"+velora/merc\"", run.Stdout);
        var row = Assert.Single(rig.Rows());
        Assert.Contains("\"ext\":\"kit\"", row);
        Assert.Contains("\"peer_ext\":\"merc\"", row);
    }

    [Fact]
    public async Task Run_KeyNotInTheStore_GivesNotNativeBeforeReadingStdin()
    {
        using var rig = Rig();
        var read = false;
        var seams = rig.Seams(new ScriptedPool(TimeProvider.System), stdin: _ => { read = true; return ValueTask.FromResult<string?>("x"); }, keys: new Dg.Phone.Tests.Listener.MutableKeys());

        var run = await rig.RunAsync(seams, "+velora", "-");

        Assert.Equal(-1, run.Exit);
        Assert.False(read);
        Assert.Empty(rig.Rows());
    }

    [Fact]
    public async Task Run_NoContact_FailsBeforeReadingStdin()
    {
        using var rig = Rig();
        var read = false;

        var run = await rig.RunAsync(rig.Seams(stdin: _ => { read = true; return ValueTask.FromResult<string?>("x"); }), "+nobody", "-");

        Assert.Equal("dg agent: no contact +nobody\n", run.Stderr);
        Assert.False(read);
    }

    [Fact]
    public async Task Run_LiveListenerOfAnotherVersion_GivesNotNativeAndSendsNothing()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "the other listener is a POSIX sleep");
        using var rig = Rig();
        using var other = Process.Start(new ProcessStartInfo("sleep", "30"))!;
        try
        {
            File.WriteAllText(PidFile.PathIn(rig.Paths), $$"""{"pid":{{other.Id}},"version":"0.0.1"}""");
            var pool = new ScriptedPool(TimeProvider.System);

            var run = await rig.RunAsync(rig.Seams(pool, verdict: _ => HolderVerdict.Ours), "+velora", "hi");

            Assert.Equal(-1, run.Exit);
            Assert.Empty(pool.Published);
            Assert.Empty(rig.Rows());
        }
        finally
        {
            other.Kill();
            other.WaitForExit();
        }
    }

    [Fact]
    public async Task Run_ListenerOfThisVersion_StaysNative()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "the other listener is a POSIX sleep");
        using var rig = Rig();
        using var other = Process.Start(new ProcessStartInfo("sleep", "30"))!;
        try
        {
            File.WriteAllText(PidFile.PathIn(rig.Paths), $$"""{"pid":{{other.Id}},"version":"{{TextRig.Version}}"}""");

            var run = await rig.RunAsync(rig.Seams(new ScriptedPool(TimeProvider.System), verdict: _ => HolderVerdict.Ours), "+velora", "hi");

            Assert.Equal(0, run.Exit);
        }
        finally
        {
            other.Kill();
            other.WaitForExit();
        }
    }

    [Theory]
    [InlineData("UPDATE contacts SET npub = 'not-an-npub'", "contact must be an npub, got \"not-an-npub\"")]
    [InlineData("UPDATE contacts SET relays = '{}'", "contact +velora has no relay list")]
    [InlineData("UPDATE contacts SET relays = '['", null)]
    public async Task Run_ContactRowIsBroken_FailsWithOneErrorLine(string sql, string? message)
    {
        using var rig = Rig();
        Dg.Phone.Tests.Store.PhoneDbHarness.Execute(rig.Db.Connection, sql);
        var pool = new ScriptedPool(TimeProvider.System);

        var run = await rig.RunAsync(rig.Seams(pool), "+velora", "hi");

        Assert.Equal(1, run.Exit);
        Assert.StartsWith("dg agent: ", run.Stderr);
        Assert.Equal(run.Stderr.Length - 1, run.Stderr.IndexOf('\n', StringComparison.Ordinal));
        Assert.Contains(message ?? "", run.Stderr);
        Assert.Empty(pool.Published);
    }

    [Fact]
    public async Task Run_ARelayStillDialsAfterTheFirstOk_GetsTheWrapBeforeTheVerbEnds()
    {
        await using var fast = new FakeRelay();
        await using var slow = new FakeRelay { HoldHandshake = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously) };
        using var rig = new TextRig();
        rig.SetRelays(slow.Url);
        var npub = rig.AddContact("velora", PeerSecret, fast.Url);
        rig.Db.WriteInboxRelayCache(Dg.Phone.Store.PhoneStore.PubkeyHex(npub), [], rig.Time.GetUtcNow().ToUnixTimeSeconds());

        var running = rig.RunAsync(rig.Seams(), "+velora", "hi");
        await fast.WaitUntilAsync(() => fast.PublishedIds.Count > 0, "the first publish");
        await Task.Delay((int)RelayPublisher.FirstOkGraceMs + 500, TestContext.Current.CancellationToken);
        slow.HoldHandshake.SetResult();
        var run = await running;

        Assert.Equal(0, run.Exit);
        Assert.Contains($"\"relays_unconfirmed\":[\"{slow.Url}\"]", run.Stdout);
        await slow.WaitUntilAsync(() => slow.PublishedIds.Count > 0, "the late publish");
    }
}
