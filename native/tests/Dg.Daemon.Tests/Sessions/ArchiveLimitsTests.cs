using Dg.Daemon.Sessions;
using Dg.Daemon.Store;

namespace Dg.Daemon.Tests.Sessions;

public sealed class ArchiveLimitsTests
{
    [Fact]
    public void Defaults_AreAHundredRowsAndSevenDays()
    {
        var config = new SessionConfig();

        Assert.Equal(100, config.ArchiveMaxRows);
        Assert.Equal(7L * 24 * 60 * 60 * 1000, config.ArchiveTtlMs);
    }

    [Fact]
    public void IdsToDrop_RowExactlyTtlOld_GoesAndOneMillisecondInsideStays()
    {
        (string, long)[] rows = [("old", 500)];

        Assert.Empty(ArchiveRetention.IdsToDrop(rows, 1_499, 10, 1_000));
        Assert.Equal(["old"], ArchiveRetention.IdsToDrop(rows, 1_500, 10, 1_000));
    }

    [Fact]
    public void IdsToDrop_FreshArchiveOverTheRowCap_DropsTheOldestRows()
    {
        (string, long)[] rows = [("older", 10), ("newer", 20)];

        Assert.Equal(["older"], ArchiveRetention.IdsToDrop(rows, 20, 1, 1_000));
        Assert.Empty(ArchiveRetention.IdsToDrop(rows, 20, 2, 1_000));
    }

    [Fact]
    public void IdsToDrop_CapOfZero_DropsEveryFreshRow()
    {
        Assert.Equal(["only"], ArchiveRetention.IdsToDrop([("only", 5)], 5, 0, 10));
    }

    [Fact]
    public void Sweep_UsesAThousandPagesAsTheWalCheckpointThreshold()
    {
        var rig = new SessionRig { WalPages = 999 };
        rig.Send(new SweepTick());

        var maintain = rig.EffectsOf<MaintainArchive>().Single();

        Assert.Equal(999, maintain.WalPages);
        Assert.Equal(1_000, maintain.WalThreshold);
    }
}
