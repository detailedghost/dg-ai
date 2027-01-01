using System.Diagnostics;
using System.Runtime.Versioning;
using Dg.Phone.Store;

namespace Dg.Phone.Tests.Store;

public sealed class PhoneDbTests : IDisposable
{
    private const long Start = PhoneDbHarness.Start;
    private static readonly string Sha = new('a', 64);
    private static readonly string Other = new('b', 64);

    private readonly PhoneDbHarness _harness = new();
    private readonly PhoneDb _db;

    public PhoneDbTests() => _db = _harness.Open();

    public void Dispose()
    {
        _db.Dispose();
        _harness.Dispose();
    }

    private string Folder(string name) => Path.Combine(_harness.Dir, name);

    private string Place(string folder, string name, long ageSeconds)
    {
        Directory.CreateDirectory(Folder(folder));
        var path = Path.Combine(Folder(folder), name);
        File.WriteAllText(path, "bytes");
        File.SetLastWriteTimeUtc(path, DateTime.UnixEpoch.AddSeconds(Start - ageSeconds));
        return path;
    }

    private string Fifo(string folder, string name, long ageSeconds)
    {
        Directory.CreateDirectory(Folder(folder));
        var path = Path.Combine(Folder(folder), name);
        using var process = Process.Start(new ProcessStartInfo("mkfifo", [path]))!;
        process.WaitForExit();
        Assert.Equal(0, process.ExitCode);
        File.SetLastWriteTimeUtc(path, DateTime.UnixEpoch.AddSeconds(Start - ageSeconds));
        return path;
    }

    private static string FileJson(string sha) =>
        $$"""{"sha256":"{{sha}}","type":"image/png","size":10}""";

    private void SeedOutbox(string sha, long createdAt, bool phi, string pubkey)
    {
        PhoneDbHarness.SeedKey(_db, "k1");
        PhoneDbHarness.Seed(
            _db,
            "INSERT INTO outbox (sha256, key_id, created_at, phi) VALUES ($sha, 'k1', $at, $phi)",
            ("$sha", sha),
            ("$at", createdAt),
            ("$phi", phi ? 1L : 0L)
        );
        PhoneDbHarness.Seed(
            _db,
            "INSERT INTO outbox_recipients (sha256, pubkey) VALUES ($sha, $pubkey)",
            ("$sha", sha),
            ("$pubkey", pubkey)
        );
    }

    [Fact]
    public void AddMessage_TwoInsertsInsideAMinuteOfTheLastPrune_ScanTheFoldersOnlyOnceTheMinutePasses()
    {
        _db.AddMessage(new MessageWrite("m1", "out", Start, "npub1me", "npub1them", "hi", 0));
        var tmp = Place(PhoneDb.FilesDir, $"{Sha}.png.1.abc.tmp", 120);

        _harness.Time.Seconds = Start + 30;
        _db.AddMessage(new MessageWrite("m2", "out", Start + 30, "npub1me", "npub1them", "hi", 0));
        var keptInsideTheMinute = File.Exists(tmp);
        _harness.Time.Seconds = Start + 61;
        _db.AddMessage(new MessageWrite("m3", "out", Start + 61, "npub1me", "npub1them", "hi", 0));

        Assert.True(keptInsideTheMinute);
        Assert.False(File.Exists(tmp));
    }

    [Fact]
    public void AddMessage_OutgoingRow_IsMarkedReadRightAway()
    {
        _db.AddMessage(new MessageWrite("out", "out", Start, "npub1me", "npub1them", "hi", 0));

        Assert.Equal(Start, _db.GetMessage("out")!.ReadAt);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("kit")]
    public void ReleaseUnread_AnotherReaderTookTheSameRowInTheSameSecond_KeepsTheMarkOfThatReader(string? ext)
    {
        _db.AddMessage(new MessageWrite("img", "in", Start, "npub1them", "npub1them", "[image]", 0));
        _db.AddMessage(new MessageWrite("txt", "in", Start, "npub1them", "npub1them", "hi", 0));
        var first = _db.TakeUnreadFor(ext, null, static row => row.Id);
        _db.FinishImage("img", "[image]", null);
        _db.TakeUnreadFor(ext, null, static row => row.Id);

        _db.ReleaseUnread(ext, first);

        Assert.Equal(["txt"], _db.UnreadFor(ext).Select(static row => row.Id));
    }

    [Fact]
    public void ReleaseUnread_TheHookDeliveredTheRowInTheSameSecond_KeepsItRead()
    {
        _db.AddMessage(new MessageWrite("txt", "in", Start, "npub1them", "npub1them", "hi", 0));
        var taken = _db.TakeUnreadFor(null, null, static row => row.Id);
        _db.MarkRead(["txt"]);

        _db.ReleaseUnread(null, taken);

        Assert.Empty(_db.UnreadFor(null));
    }

    [Theory]
    [InlineData(600, true)]
    [InlineData(601, false)]
    public void AddMessage_HeldReceiptGetsOld_CountsForTenMinutesWithNoPruneBefore(long age, bool delivered)
    {
        _db.MarkDelivered("late", "npub1them", "npub1me", Start);
        _harness.Time.Seconds = Start + age;

        _db.AddMessage(new MessageWrite("late", "out", Start, "npub1me", "npub1them", "hi", 0));

        Assert.Equal(delivered ? Start : null, _db.GetMessage("late")!.DeliveredAt);
    }

    [Fact]
    public void AddMessage_IncomingRow_StoresFileJsonPhiAndTheLocalArrivalTime()
    {
        _harness.Time.Seconds = Start + 5;
        _db.AddMessage(
            new MessageWrite(
                "rich",
                "in",
                Start,
                "npub1them",
                "npub1them",
                "[image]",
                1,
                File: FileJson(Sha),
                Phi: true,
                Ext: "build",
                PeerExt: "ci"
            )
        );

        var row = _db.GetMessage("rich")!;

        Assert.Equal(FileJson(Sha), row.File);
        Assert.Equal(1, row.Phi);
        Assert.Equal(Start + 5, row.ReceivedAt);
        Assert.Equal(("build", "ci"), (row.Ext, row.PeerExt));
        Assert.Null(row.ReadAt);
        Assert.Null(_db.GetMessage("plain-missing"));
    }

    [Fact]
    public void InsertPending_StoredPhiRowPastItsTtlBeforeAnyPrune_IsRefused()
    {
        _db.AddMessage(
            new MessageWrite("phi", "in", Start, "npub1them", "npub1them", "x", 0, Phi: true)
        );
        _harness.Time.Seconds = Start + PhoneDb.PhiTtlSeconds + 1;

        var held = _db.InsertPending(new("phi", "room-a", "npub1them", "[]", null, "x", Start, Phi: true));

        Assert.False(held);
        Assert.Null(_db.PendingByRumor("phi"));
    }

    [Theory]
    [InlineData(null)]
    [InlineData("kit")]
    public void Reads_PhiRowThatExpiredBeforeAPrune_IsNeitherListedNorCounted(string? ext)
    {
        _db.AddMessage(new MessageWrite("phi", "in", Start, "npub1them", "npub1them", "x", 0, Phi: true, Ext: ext));
        _db.AddMessage(new MessageWrite("plain", "in", Start, "npub1them", "npub1them", "y", 0, Ext: ext));
        _harness.Time.Seconds = Start + PhoneDb.PhiTtlSeconds + 1;

        Assert.Equal(["plain"], _db.UnreadFor(ext).Select(static row => row.Id));
        Assert.Equal(["plain"], _db.RecentMessages(10, null, null, ext).Select(static row => row.Id));
        Assert.Equal(ext is null ? 0 : 1, _db.WaitingByExtension().Sum(static pair => pair.Count));
        Assert.Equal(["plain"], _db.TakeUnreadFor(ext, null, static row => row.Id).Select(static taken => taken.Row.Id));
    }

    [Theory]
    [InlineData(null)]
    [InlineData("kit")]
    public void Reads_RowOlderThanTheTtlBeforeAPrune_IsNeitherListedNorCounted(string? ext)
    {
        _db.AddMessage(new MessageWrite("plain", "in", Start, "npub1them", "npub1them", "y", 0, Ext: ext));
        _harness.Time.Seconds = Start + PhoneDb.MessageTtlSeconds + 1;

        Assert.Empty(_db.UnreadFor(ext));
        Assert.Empty(_db.RecentMessages(10, null, null, ext));
        Assert.Empty(_db.WaitingByExtension());
        Assert.Empty(_db.TakeUnreadFor(ext, null, static row => row.Id));
    }

    [Fact]
    public void AddMessage_ExpiredPhiId_IsRefusedUntilTheReplayWindowEnds()
    {
        _db.AddMessage(
            new MessageWrite("phi", "in", Start, "npub1them", "npub1them", "x", 0, Phi: true)
        );
        _harness.Time.Seconds = Start + PhoneDb.PhiTtlSeconds + 1;
        _db.PruneMessages();
        Assert.Null(_db.GetMessage("phi"));

        var again = _db.AddMessage(
            new MessageWrite("phi", "in", _harness.Time.Seconds, "npub1them", "npub1them", "x", 0)
        );

        Assert.False(again);
        _harness.Time.Seconds =
            Start + PhoneDb.PhiTtlSeconds + 1 + PhoneDb.MessageTtlSeconds + PhoneDb.LookbackSeconds;
        Assert.True(
            _db.AddMessage(
                new MessageWrite(
                    "phi",
                    "in",
                    _harness.Time.Seconds,
                    "npub1them",
                    "npub1them",
                    "x",
                    0
                )
            )
        );
    }

    [Fact]
    public void NextDeliverable_UnreadRows_ReturnsTheOldestUnderTheAttemptCap()
    {
        _db.AddMessage(PhoneDbHarness.Message("b", Start - 10));
        _db.AddMessage(PhoneDbHarness.Message("a", Start - 20));
        _db.AddMessage(PhoneDbHarness.Message("c", Start - 5));
        _db.BumpAttempts("a");
        _db.BumpAttempts("a");

        Assert.Equal("b", _db.NextDeliverable(2)!.Id);
        Assert.Equal("a", _db.NextDeliverable(3)!.Id);
    }

    [Fact]
    public void NextDeliverable_EveryUnreadRowAtOrOverTheCap_ReturnsNull()
    {
        _db.AddMessage(PhoneDbHarness.Message("a", Start - 20));
        _db.BumpAttempts("a");

        Assert.Null(_db.NextDeliverable(1));
    }

    [Fact]
    public void NextDeliverable_ReadRowsPhoneNoticesAndPendingImages_AreSkipped()
    {
        PhoneDbHarness.SeedKey(_db, "default");
        _db.AddMessage(PhoneDbHarness.Message("read", Start - 40));
        _db.MarkRead(["read"]);
        _db.AddMessage(PhoneDbHarness.Message("notice", Start - 30, PhoneDb.SystemSender));
        _db.AddMessage(PhoneDbHarness.Message("image", Start - 20));
        _db.AddImageFetch(new("image", "ab", "default", "x", "ox", 1, "k", "n", Start, Start + 60));
        _db.AddMessage(PhoneDbHarness.Message("plain", Start - 10));

        Assert.Equal("plain", _db.NextDeliverable(5)!.Id);
    }

    [Fact]
    public void StuckMessages_ListsOldestFirstAndLeavesRowsUnderTheCapOut()
    {
        _db.AddMessage(PhoneDbHarness.Message("new", Start - 5));
        _db.AddMessage(PhoneDbHarness.Message("old", Start - 20));
        _db.AddMessage(PhoneDbHarness.Message("fine", Start - 1));
        foreach (var id in new[] { "new", "old" })
        {
            _db.BumpAttempts(id);
            _db.BumpAttempts(id);
        }

        Assert.Equal(["old", "new"], _db.StuckMessages(2).Select(row => row.Id));
    }

    [Fact]
    public void MarkRead_Ids_SetsReadAtToNow()
    {
        _db.AddMessage(PhoneDbHarness.Message("a", Start - 1));
        _harness.Time.Seconds = Start + 9;

        _db.MarkRead(["a"]);

        Assert.Equal(Start + 9, _db.GetMessage("a")!.ReadAt);
    }

    [Fact]
    public void ListLiveInvites_OnlyUnexpiredRows_SoonestFirst()
    {
        PhoneDbHarness.SeedKey(_db, "default");
        foreach (
            var (secret, at) in new[]
            {
                ("late", Start + 20),
                ("gone", Start - 1),
                ("soon", Start + 5),
            }
        )
            PhoneDbHarness.Seed(
                _db,
                "INSERT INTO invites (secret, expires_at, as_name, name, key_id, relays) VALUES ($s, $at, 'dg', NULL, 'default', '[]')",
                ("$s", secret),
                ("$at", at)
            );

        Assert.Equal(["soon", "late"], _db.ListLiveInvites().Select(row => row.Secret));
    }

    [Fact]
    public void ImageFetches_Rows_AreOrderedByNextTimeThenMessage()
    {
        PhoneDbHarness.SeedKey(_db, "default");
        foreach (var (id, next) in new[] { ("b", 5L), ("a", 5L), ("c", 1L) })
            _db.AddImageFetch(new(id, "ab", "default", "x", "ox", 1, "k", "n", next, Start + 60));

        Assert.Equal(["c", "a", "b"], _db.ImageFetches().Select(row => row.MessageId));
    }

    [Fact]
    public void HasPlainImage_OnlyAReceivedNonPhiRowWithThatHash_Counts()
    {
        _db.AddMessage(PhoneDbHarness.Message("plain", Start - 1) with { File = FileJson(Sha) });
        _db.AddMessage(
            PhoneDbHarness.Message("secret", Start - 1) with
            {
                File = FileJson(Other),
                Phi = true,
            }
        );

        Assert.True(_db.HasPlainImage(Sha));
        Assert.False(_db.HasPlainImage(Other));
    }

    [Fact]
    public void OutboxKeyId_UnknownBlob_IsNullAndRecipientsAreEmpty()
    {
        SeedOutbox(Sha, Start, phi: false, "pub1");

        Assert.Equal("k1", _db.OutboxKeyId(Sha));
        Assert.Equal(["pub1"], _db.OutboxRecipients(Sha));
        Assert.Null(_db.OutboxKeyId(Other));
        Assert.Empty(_db.OutboxRecipients(Other));
    }

    [Fact]
    public void PruneMessages_Outbox_RemovesRowsAndFilesOlderThanSevenDaysAndKeepsFreshOnes()
    {
        SeedOutbox(Sha, Start - PhoneDb.MessageTtlSeconds - 1, phi: false, "pub1");
        SeedOutbox(Other, Start, phi: false, "pub2");
        var old = Place(PhoneDb.OutboxDir, Sha, PhoneDb.MessageTtlSeconds + 1);
        var fresh = Place(PhoneDb.OutboxDir, Other, 60);

        _db.PruneMessages();

        Assert.False(File.Exists(old));
        Assert.True(File.Exists(fresh));
        Assert.Empty(_db.OutboxRecipients(Sha));
        Assert.Equal(["pub2"], _db.OutboxRecipients(Other));
    }

    [Fact]
    public void PruneMessages_PhiBlob_GoesAfterADayWhileAPlainBlobOfTheSameAgeStays()
    {
        SeedOutbox(Sha, Start - PhoneDb.PhiTtlSeconds - 1, phi: true, "pub1");
        SeedOutbox(Other, Start - PhoneDb.PhiTtlSeconds - 1, phi: false, "pub2");
        var phi = Place(PhoneDb.OutboxDir, Sha, PhoneDb.PhiTtlSeconds + 1);
        var plain = Place(PhoneDb.OutboxDir, Other, PhoneDb.PhiTtlSeconds + 1);

        _db.PruneMessages();

        Assert.False(File.Exists(phi));
        Assert.Empty(_db.OutboxRecipients(Sha));
        Assert.True(File.Exists(plain));
        Assert.Equal(["pub2"], _db.OutboxRecipients(Other));
    }

    [Fact]
    public void PruneMessages_OutboxFileWithNoRow_IsRemovedOnceOld()
    {
        var leftover = Place(PhoneDb.OutboxDir, $"{Sha}.123.tmp", PhoneDb.MessageTtlSeconds + 1);
        var recent = Place(PhoneDb.OutboxDir, $"{Other}.123.tmp", 5);

        _db.PruneMessages();

        Assert.False(File.Exists(leftover));
        Assert.True(File.Exists(recent));
    }

    [Fact]
    public void PruneMessages_SymlinkInTheOutbox_IsNeverFollowedOrRemoved()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "symbolic links need a privilege on Windows");
        var target = Path.Combine(_harness.Dir, "keep.txt");
        File.WriteAllText(target, "keep");
        Directory.CreateDirectory(Folder(PhoneDb.OutboxDir));
        var link = Path.Combine(Folder(PhoneDb.OutboxDir), Sha);
        File.CreateSymbolicLink(link, target);
        SeedOutbox(Sha, Start - PhoneDb.MessageTtlSeconds - 1, phi: false, "pub1");

        _db.PruneMessages();

        Assert.Equal("keep", File.ReadAllText(target));
        Assert.NotNull(new FileInfo(link).LinkTarget);
        Assert.Empty(_db.OutboxRecipients(Sha));
    }

    [Fact]
    [UnsupportedOSPlatform("windows")]
    public void PruneMessages_NamedPipeInTheFolders_IsNeverRemoved()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "named pipes made by mkfifo");
        var old = PhoneDb.MessageTtlSeconds + 1;
        var outbox = Fifo(PhoneDb.OutboxDir, $"{Sha}.123.tmp", old);
        var files = Fifo(PhoneDb.FilesDir, "notes.txt", old);
        var vault = Fifo(PhoneDb.VaultDir, "stray", old);

        _db.PruneMessages();

        Assert.True(File.Exists(outbox));
        Assert.True(File.Exists(files));
        Assert.True(File.Exists(vault));
    }

    [Fact]
    [UnsupportedOSPlatform("windows")]
    public void PruneMessages_FolderThatCannotBeRead_IsSkippedInsteadOfFailingTheOpen()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix file modes");
        Assert.SkipWhen(Environment.IsPrivilegedProcess, "a privileged process reads any folder");
        var old = PhoneDb.MessageTtlSeconds + 1;
        var stale = new[]
        {
            Place(PhoneDb.OutboxDir, $"{Sha}.123.tmp", old),
            Place(PhoneDb.FilesDir, "notes.txt", old),
            Place(PhoneDb.VaultDir, "stray", old),
        };
        string[] folders = [PhoneDb.OutboxDir, PhoneDb.FilesDir, PhoneDb.VaultDir];
        foreach (var folder in folders)
            File.SetUnixFileMode(Folder(folder), UnixFileMode.None);
        try
        {
            _db.PruneMessages();
        }
        finally
        {
            foreach (var folder in folders)
                File.SetUnixFileMode(
                    Folder(folder),
                    UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute
                );
        }

        Assert.All(stale, path => Assert.True(File.Exists(path)));
    }

    [Fact]
    public void PruneMessages_PrunedRow_UnlinksItsFileUnlessAnotherRowStillUsesIt()
    {
        _db.AddMessage(
            PhoneDbHarness.Message("phi", Start) with
            {
                Phi = true,
                File = FileJson(Sha),
            }
        );
        _db.AddMessage(PhoneDbHarness.Message("plain", Start) with { File = FileJson(Other) });
        _db.AddMessage(
            PhoneDbHarness.Message("twin", Start) with
            {
                Phi = true,
                File = FileJson(Other),
            }
        );
        var gone = Place(PhoneDb.FilesDir, $"{Sha}.png", 0);
        var kept = Place(PhoneDb.FilesDir, $"{Other}.png", 0);
        _harness.Time.Seconds = Start + PhoneDb.PhiTtlSeconds + 1;

        _db.PruneMessages();

        Assert.False(File.Exists(gone));
        Assert.True(File.Exists(kept));
    }

    [Fact]
    public void PruneMessages_Files_RemovesLeftoverTempWritesAndOldOrphansButKeepsAFreshOne()
    {
        var tmp = Place(PhoneDb.FilesDir, $"{Sha}.png.1.abc.tmp", 120);
        var orphan = Place(PhoneDb.FilesDir, $"{Other}.png", PhoneDb.PhiTtlSeconds + 1);
        var fresh = Place(PhoneDb.FilesDir, $"{new string('9', 64)}.png", 5);
        var badName = Place(PhoneDb.FilesDir, "notes.txt", 5);

        _db.PruneMessages();

        Assert.False(File.Exists(tmp));
        Assert.False(File.Exists(orphan));
        Assert.True(File.Exists(fresh));
        Assert.False(File.Exists(badName));
    }

    [Fact]
    [System.Runtime.Versioning.UnsupportedOSPlatform("windows")]
    public void PruneMessages_WithLockWaitAndAFileThatCannotBeRemoved_KeepsTheRowDeletions()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix file modes");
        _db.AddMessage(new MessageWrite("old", "in", Start, "npub1them", "npub1them", "x", 0, Phi: true));
        var orphan = Place(PhoneDb.FilesDir, $"{Other}.png", PhoneDb.PhiTtlSeconds + 1);
        _harness.Time.Seconds = Start + PhoneDb.PhiTtlSeconds + 1;
        var folder = Folder(PhoneDb.FilesDir);
        var mode = File.GetUnixFileMode(folder);
        File.SetUnixFileMode(folder, UnixFileMode.UserRead | UnixFileMode.UserExecute);
        try
        {
            Assert.Throws<UnauthorizedAccessException>(() => _db.PruneMessages(TimeSpan.FromSeconds(1)));
        }
        finally
        {
            File.SetUnixFileMode(folder, mode);
        }

        Assert.Null(_db.GetMessage("old"));
        Assert.True(File.Exists(orphan));
    }

    [Fact]
    public void PruneMessages_SymlinkInFiles_IsNeverFollowedOrRemoved()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "symbolic links need a privilege on Windows");
        var target = Path.Combine(_harness.Dir, "keep.png");
        File.WriteAllText(target, "keep");
        Directory.CreateDirectory(Folder(PhoneDb.FilesDir));
        File.CreateSymbolicLink(Path.Combine(Folder(PhoneDb.FilesDir), $"{Sha}.png"), target);
        _db.AddMessage(
            PhoneDbHarness.Message("phi", Start) with
            {
                Phi = true,
                File = FileJson(Sha),
            }
        );
        _harness.Time.Seconds = Start + PhoneDb.PhiTtlSeconds + 1;

        _db.PruneMessages();

        Assert.Equal("keep", File.ReadAllText(target));
    }

    [Fact]
    public void PruneMessages_Vault_RemovesExpiredItemsStrayFilesAndOldViewerCopies()
    {
        var id = new string('c', 32);
        var strayId = new string('d', 32);
        var keptId = new string('e', 32);
        _db.AddVaultItem(
            new(id, "gone", "npub1them", "image/png", 1, "2026-12", Start - 100, Start - 1, null)
        );
        _db.AddVaultItem(
            new(
                keptId,
                "kept",
                "npub1them",
                "image/png",
                1,
                "2026-12",
                Start - 100,
                Start + 100,
                null
            )
        );
        var expired = Place(PhoneDb.VaultDir, id, 100);
        var stray = Place(PhoneDb.VaultDir, strayId, 120);
        var live = Place(PhoneDb.VaultDir, keptId, 120);
        var view = Place(PhoneDb.VaultDir, $"{keptId}.view.png", 3601);
        var freshView = Place(PhoneDb.VaultDir, $"{strayId}.view.png", 10);

        _db.PruneMessages();

        Assert.False(File.Exists(expired));
        Assert.False(File.Exists(stray));
        Assert.True(File.Exists(live));
        Assert.False(File.Exists(view));
        Assert.True(File.Exists(freshView));
        Assert.False(_db.VaultNameTaken("gone"));
        Assert.True(_db.VaultNameTaken("KEPT"));
    }

    [Fact]
    public void Threads_InsertedRows_ReadBackByIdAndHandle()
    {
        PhoneDbHarness.SeedKey(_db, "default");
        var row = new ThreadRow("t1", "#crew", "crew", "default", Start, "listen");
        _db.InsertThread(row);

        Assert.Equal(row, _db.GetThread("t1"));
        Assert.Equal(row, _db.GetThreadByHandle("#crew"));
        Assert.Null(_db.GetThread("t2"));
    }

    [Theory]
    [InlineData("in")]
    [InlineData("out")]
    public void AddMessage_HeldPhiMessageExpiredBeforeACleanupRan_IsNotStored(string direction)
    {
        _db.InsertPending(new("r1", "room-a", "npub1me", "[]", null, "one", Start, Phi: true));
        _harness.Time.Seconds = Start + PhoneDb.PhiTtlSeconds + 1;

        Assert.False(_db.AddMessage(new("r1", direction, Start, "npub1me", "npub1me", "one", 0, ThreadId: "room-a", Phi: true)));

        Assert.Null(_db.GetMessage("r1"));
        Assert.Empty(_db.ListPending());
    }

    [Fact]
    public void Pending_HeldRows_ListInArrivalOrderAndFeedTheHeldNotice()
    {
        _db.InsertPending(new("r2", "room-b", "npub1them", "[]", null, "two", Start - 5));
        _harness.Time.Seconds = Start + 1;
        _db.InsertPending(new("r1", "room-a", "npub1them", "[]", "plans", "one", Start - 6));
        _db.SyncHeldNotice();

        Assert.Equal(["r2", "r1"], _db.ListPending().Select(row => row.RumorId));
        Assert.Equal("one", _db.PendingByRumor("r1")!.Text);
        Assert.Equal(new HeldNotice("2 held groups", Start + 1), _db.ReadHeldNotice());
        Assert.Null(_db.PendingByRumor("none"));
    }
}
