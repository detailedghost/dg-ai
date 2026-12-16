using Dg.Core.Redact;
using Dg.Daemon.Tests.Serve;

namespace Dg.Daemon.Tests.Sessions;

[Collection(SharedSecretRegistryCollection.Name)]
public sealed class SessionTokenMaskingTests
{
    [Fact]
    public async Task MintedToken_IsMaskedInALaterLogLine()
    {
        await using var run = ServeSessions.NewRun();

        var body = await ServeSessions.StartAsync(run, run.Root, TestContext.Current.CancellationToken);

        var token = body.GetProperty("token").GetString()!;
        Assert.DoesNotContain(token, Redaction.Text($"later log line carries {token} verbatim"), StringComparison.Ordinal);
        var unregistered = new string(token.Reverse().ToArray());
        Assert.Contains(unregistered, Redaction.Text($"control {unregistered} stays"), StringComparison.Ordinal);
    }

    [Fact]
    public async Task TokenOfARestoredSession_IsMaskedAfterTheNextStart()
    {
        await using var first = ServeSessions.NewRun();
        var body = await ServeSessions.StartAsync(first, first.Root, TestContext.Current.CancellationToken);
        var token = body.GetProperty("token").GetString()!;
        await first.SignalAndWaitAsync();
        SecretRegistry.Default.Clear();
        await using var second = ServeSessions.NewRun(env => ServeSessions.ShareHome(first, env));

        await second.WaitForPidFileAsync();

        Assert.DoesNotContain(token, Redaction.Text($"restored {token}"), StringComparison.Ordinal);
    }
}
