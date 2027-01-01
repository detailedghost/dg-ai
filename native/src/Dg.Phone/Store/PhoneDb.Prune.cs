using System.Runtime.CompilerServices;

namespace Dg.Phone.Store;

public sealed partial class PhoneDb
{
    private const long TmpGraceSeconds = 60;
    private const long VaultViewGraceSeconds = 60 * 60;
    private const string ExpiredMessages = "ts < $cutoff OR (phi = 1 AND received_at < $phiCutoff)";
    private const string ExpiredPending = "received_at < $cutoff OR (phi = 1 AND received_at < $phiCutoff)";

    /// <summary>False also for an expired row that no prune has removed yet.</summary>
    [MethodImpl(MethodImplOptions.Synchronized)]
    public bool KeepsMessage(string id) =>
        Exists(
            $"SELECT 1 FROM messages WHERE id = $id AND ({ExpiredMessages}) IS NOT TRUE",
            ("$id", id),
            ("$cutoff", Now - MessageTtlSeconds),
            ("$phiCutoff", Now - PhiTtlSeconds)
        );

    /// <summary>False also for an expired row that no prune has removed yet.</summary>
    [MethodImpl(MethodImplOptions.Synchronized)]
    public bool KeepsPending(string rumorId) =>
        Exists(
            $"SELECT 1 FROM pending_threads WHERE rumor_id = $id AND ({ExpiredPending}) IS NOT TRUE",
            ("$id", rumorId),
            ("$cutoff", Now - MessageTtlSeconds),
            ("$phiCutoff", Now - PhiTtlSeconds)
        );

    public void PruneMessages(TimeSpan lockWait) => PruneMessagesWithin(lockWait);

    /// <summary>For a message that already left: a failed cleanup must not lose its row. The next prune tries again.</summary>
    private void TryPruneMessages()
    {
        try
        {
            PruneMessagesThrottled();
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or Microsoft.Data.Sqlite.SqliteException) { }
    }

    private const long InsertPruneSeconds = 60;

    private long? _lastPrune;

    private void PruneMessagesThrottled()
    {
        if (_lastPrune is { } last && Now >= last && Now - last < InsertPruneSeconds)
            return;
        PruneMessages();
    }

    public void PruneMessages() => PruneMessagesWithin(null);

    [MethodImpl(MethodImplOptions.Synchronized)]
    private void PruneMessagesWithin(TimeSpan? lockWait)
    {
        var now = Now;
        _lastPrune = now;
        var cutoff = now - MessageTtlSeconds;
        var phiCutoff = now - PhiTtlSeconds;
        var doomed = FileNames(
            $"SELECT file FROM messages WHERE file IS NOT NULL AND direction = 'in' AND ({ExpiredMessages})",
            ("$cutoff", cutoff),
            ("$phiCutoff", phiCutoff)
        );
        var tombstoneUntil = now + MessageTtlSeconds + LookbackSeconds;
        Transaction(() =>
        {
            Run("DELETE FROM expired_ids WHERE expires_at <= $now", ("$now", now));
            Run(
                "INSERT OR IGNORE INTO expired_ids (id, expires_at) SELECT id, $until FROM messages WHERE phi = 1 AND received_at < $phiCutoff",
                ("$until", tombstoneUntil),
                ("$phiCutoff", phiCutoff)
            );
            Run(
                $"DELETE FROM messages WHERE {ExpiredMessages}",
                ("$cutoff", cutoff),
                ("$phiCutoff", phiCutoff)
            );
            Run("DELETE FROM image_fetches WHERE message_id NOT IN (SELECT id FROM messages)");
            Run("DELETE FROM pings WHERE sent_at < $cutoff", ("$cutoff", cutoff));
            Run("DELETE FROM early_receipts WHERE at < $early", ("$early", now - EarlyReceiptSeconds));
            PruneHeldThreads();
            return true;
        }, lockWait);
        PruneOutbox(cutoff, phiCutoff, lockWait);
        PruneFiles(doomed, phiCutoff, now);
        PruneVault(now, lockWait);
    }

    [MethodImpl(MethodImplOptions.Synchronized)]
    public void PruneHeldThreads()
    {
        var now = Now;
        var cutoff = now - MessageTtlSeconds;
        var phiCutoff = now - PhiTtlSeconds;
        var pendingBefore = Count("SELECT COUNT(*) FROM pending_threads");
        Run(
            "INSERT OR IGNORE INTO expired_ids (id, expires_at) SELECT rumor_id, $until FROM pending_threads WHERE phi = 1 AND received_at < $phiCutoff",
            ("$until", now + MessageTtlSeconds + LookbackSeconds),
            ("$phiCutoff", phiCutoff)
        );
        Run(
            $"DELETE FROM pending_threads WHERE {ExpiredPending}",
            ("$cutoff", cutoff),
            ("$phiCutoff", phiCutoff)
        );
        if (Count("SELECT COUNT(*) FROM pending_threads") != pendingBefore)
            SyncHeldNotice();
    }

    private void PruneVault(long now, TimeSpan? lockWait)
    {
        var folder = Path.Join(_dir, VaultDir);
        List<string> expired = [];
        using (
            var command = Command(
                "SELECT id FROM vault_items WHERE expires_at <= $now",
                ("$now", now)
            )
        )
        using (var reader = command.ExecuteReader())
        {
            while (reader.Read())
                expired.Add(reader.GetString(0));
        }
        if (expired.Count > 0)
        {
            Transaction(() =>
            {
                foreach (var id in expired)
                    RemoveVaultItem(id);
                return true;
            }, lockWait);
            foreach (var id in expired)
                Remove(Path.Join(folder, id));
        }
        foreach (var file in FilesIn(folder))
        {
            var name = file.Name;
            var age = now - ModifiedSeconds(file);
            var stale = ImageFiles.VaultViewPattern().IsMatch(name)
                ? age > VaultViewGraceSeconds
                : age > TmpGraceSeconds
                    && !(
                        ImageFiles.VaultIdPattern().IsMatch(name)
                        && Exists("SELECT 1 FROM vault_items WHERE id = $id", ("$id", name))
                    );
            if (stale)
                Remove(file.FullName);
        }
    }

    private void PruneOutbox(long cutoff, long phiCutoff, TimeSpan? lockWait)
    {
        HashSet<string> expired = [];
        using (
            var command = Command(
                "SELECT sha256 FROM outbox WHERE created_at < $cutoff OR (phi = 1 AND created_at < $phiCutoff)",
                ("$cutoff", cutoff),
                ("$phiCutoff", phiCutoff)
            )
        )
        using (var reader = command.ExecuteReader())
        {
            while (reader.Read())
                expired.Add(reader.GetString(0));
        }
        if (expired.Count > 0)
        {
            Transaction(() =>
            {
                foreach (var sha in expired)
                    RemoveOutbox(sha);
                return true;
            }, lockWait);
        }
        foreach (var file in FilesIn(Path.Join(_dir, OutboxDir)))
        {
            var stale =
                expired.Contains(file.Name)
                || (
                    !Exists("SELECT 1 FROM outbox WHERE sha256 = $sha", ("$sha", file.Name))
                    && ModifiedSeconds(file) < phiCutoff
                );
            if (stale)
                Remove(file.FullName);
        }
    }

    private void PruneFiles(HashSet<string> doomed, long phiCutoff, long now)
    {
        var folder = Path.Join(_dir, FilesDir);
        var files = FilesIn(folder);
        if (files.Count == 0)
            return;
        var referenced = FileNames(
            "SELECT file FROM messages WHERE file IS NOT NULL AND direction = 'in'"
        );
        var tmpCutoff = now - TmpGraceSeconds;
        foreach (var file in files)
        {
            var name = file.Name;
            var age = ModifiedSeconds(file);
            var stale = name.EndsWith(".tmp", StringComparison.Ordinal)
                ? age < tmpCutoff
                : !referenced.Contains(name)
                    && (
                        doomed.Contains(name)
                        || !ImageFiles.NamePattern().IsMatch(name)
                        || age < phiCutoff
                    );
            if (stale)
                Remove(file.FullName);
        }
    }

    private HashSet<string> FileNames(
        string sql,
        params ReadOnlySpan<(string Name, object? Value)> args
    )
    {
        HashSet<string> names = [];
        using var command = Command(sql, args);
        using var reader = command.ExecuteReader();
        while (reader.Read())
        {
            if (ImageFiles.NameOf(reader.GetString(0)) is { } name)
                names.Add(name);
        }
        return names;
    }

    private static List<FileInfo> FilesIn(string folder)
    {
        List<FileInfo> files = [];
        if (!Directory.Exists(folder))
            return files;
        try
        {
            foreach (var entry in new DirectoryInfo(folder).EnumerateFileSystemInfos())
            {
                if (entry is FileInfo file && RegularFiles.Is(file))
                    files.Add(file);
            }
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            return [];
        }
        return files;
    }

    private static void Remove(string path)
    {
        try
        {
            File.Delete(path);
        }
        catch (DirectoryNotFoundException) { }
    }

    private static double ModifiedSeconds(FileInfo file) =>
        new DateTimeOffset(file.LastWriteTimeUtc).ToUnixTimeMilliseconds() / 1000.0;
}
