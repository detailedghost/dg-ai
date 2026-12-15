using System.Text;
using Dg.Daemon.Crypto;
using Dg.Daemon.Tests.Rig;

namespace Dg.Daemon.Tests.Store;

public sealed class StoreStatusTests : IDisposable
{
    private readonly StoreHome _home = new();

    public void Dispose() => _home.Dispose();

    private static bool FileHolds(string path, string needle) =>
        File.Exists(path) && SharedFile.ReadAllBytes(path).AsSpan().IndexOf(Encoding.UTF8.GetBytes(needle)) >= 0;

    [Fact]
    public void InsertStatusEvent_State_StaysOutOfTheDbFileAndItsWalSidecar()
    {
        var rig = StoreRig.Open(_home);

        rig.InsertStatusEvent("session-status-1", "awaiting-input");

        Assert.False(FileHolds(_home.WalPath, "awaiting-input"));
        rig.Dispose();
        Assert.False(FileHolds(_home.DbPath, "awaiting-input"));
        Assert.False(FileHolds(_home.WalPath, "awaiting-input"));
    }

    [Fact]
    public void PeekStatusEvents_ThreeStates_ComesBackInInsertionOrderWithRisingSeq()
    {
        using var rig = StoreRig.Open(_home);
        foreach (var state in new[] { "running", "awaiting-input", "agent-gone" })
            rig.InsertStatusEvent("session-status-2", state);

        var events = rig.PeekStatusEvents("session-status-2");

        Assert.Equal(new[] { "running", "awaiting-input", "agent-gone" }, events.Select(status => status.State));
        Assert.True(events[0].Seq < events[1].Seq);
        Assert.True(events[1].Seq < events[2].Seq);
    }

    [Fact]
    public void InsertStatusEvent_NewSession_CreatesTheSessionRowAndStampsTheEvent()
    {
        using var rig = StoreRig.Open(_home);
        var at = new DateTimeOffset(2026, 1, 2, 3, 4, 5, 678, TimeSpan.Zero);

        var inserted = rig.InsertStatusEvent("fresh-session", "running", at);

        Assert.Equal("fresh-session", inserted.SessionId);
        Assert.Equal("2026-01-02T03:04:05.678Z", Assert.Single(rig.PeekStatusEvents("fresh-session")).CreatedAt);
        using var raw = RawDb.Open(_home.DbPath);
        Assert.Equal(1, RawDb.Count(raw, "SELECT COUNT(*) FROM sessions WHERE id = 'fresh-session'"));
    }

    [Fact]
    public void PeekStatusEvents_CiphertextSwappedOntoAnotherRowOfTheSession_FailsAuthentication()
    {
        var sessionId = "session-status-3";
        using (var rig = StoreRig.Open(_home))
        {
            rig.InsertStatusEvent(sessionId, "running");
            rig.InsertStatusEvent(sessionId, "agent-gone");
        }
        using (var raw = RawDb.Open(_home.DbPath, readOnly: false))
        {
            RawDb.Run(
                raw,
                $"UPDATE status_events SET progress_ciphertext = (SELECT progress_ciphertext FROM status_events WHERE session_id = '{sessionId}' ORDER BY seq DESC LIMIT 1), "
                    + $"progress_iv = (SELECT progress_iv FROM status_events WHERE session_id = '{sessionId}' ORDER BY seq DESC LIMIT 1), "
                    + $"progress_tag = (SELECT progress_tag FROM status_events WHERE session_id = '{sessionId}' ORDER BY seq DESC LIMIT 1) "
                    + $"WHERE seq = (SELECT MIN(seq) FROM status_events WHERE session_id = '{sessionId}')"
            );
        }
        using var reopened = StoreRig.Open(_home);

        Assert.Throws<EnvelopeException>(() => reopened.PeekStatusEvents(sessionId));
    }
}
