using System.Text.Json.Nodes;
using Dg.Daemon.Log;

namespace Dg.Daemon.Tests.Credentials;

public sealed class CredentialsLogRedactionTests : IDisposable
{
    private readonly CredentialsCliRig _rig = new();
    private readonly string _logDir = Directory.CreateTempSubdirectory("dg-cred-log-").FullName;

    public void Dispose()
    {
        _rig.Dispose();
        Directory.Delete(_logDir, recursive: true);
    }

    private async Task<string> LogLineAsync(string line)
    {
        var logger = new DaemonLogger(_logDir, TimeProvider.System);
        logger.Error(line);
        await logger.FlushAsync();
        return string.Concat(Directory.GetFiles(_logDir).Select(SharedFile.ReadAllText));
    }

    [Fact]
    public async Task Log_ValueStoredBySet_IsMaskedInALaterLine()
    {
        const string value = "stored-by-set-secret-2f6a90d1";
        _rig.Set("consumer/example", value);

        var written = await LogLineAsync($"session failed for {value} at consumer/example");

        Assert.DoesNotContain(value, written, StringComparison.Ordinal);
        Assert.Contains("[redacted]", written, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Log_ValueNotedByIntake_IsMaskedEvenWhenTheSubmitWasRefused()
    {
        const string value = "noted-by-intake-secret-8c3e51b7";
        _rig.Call("intake", new JsonObject { ["name"] = "db/pg1", ["meta"] = new JsonObject() });
        var origin = $"http://127.0.0.1:{_rig.Rig.Port}";

        var refused = _rig.Rig.Request(
            "POST",
            "/secret-intake",
            $$"""{"code":"never-minted","value":"{{value}}"}""",
            new Dictionary<string, string> { ["Content-Type"] = "application/json", ["Origin"] = origin }
        );

        Assert.Equal(404, refused.Status);
        var written = await LogLineAsync($"submit failed for {value}");
        Assert.DoesNotContain(value, written, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Log_GrantTokenAndCredentialValue_NeverReachTheLogSinkFromTheReducerEffects()
    {
        const string value = "granted-value-secret-7d41c9e2";
        _rig.Set("svc/x", value);
        _rig.Call("grant", new JsonObject { ["prefix"] = "svc" });
        var token = File.ReadAllText(Path.Combine(_rig.GrantsDir, "svc.token")).Trim();

        var writes = _rig.Rig.LogLines.ToList();

        Assert.All(writes, line => Assert.DoesNotContain(value, line, StringComparison.Ordinal));
        Assert.All(writes, line => Assert.DoesNotContain(token, line, StringComparison.Ordinal));
        var written = await LogLineAsync($"line holding {token} and {value}");
        Assert.DoesNotContain(token, written, StringComparison.Ordinal);
        Assert.DoesNotContain(value, written, StringComparison.Ordinal);
    }
}
