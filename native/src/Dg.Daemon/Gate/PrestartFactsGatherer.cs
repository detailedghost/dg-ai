using System.Buffers.Binary;
using Dg.Core.Daemon;
using Dg.Core.Json;
using Dg.Core.Paths;
using Dg.Core.Process;
using Microsoft.Data.Sqlite;
using Dg.Daemon.Config;
using Dg.Daemon.Store;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Gate;

public sealed record GatherSeams
{
    public required IReadOnlyDictionary<string, string?> Env { get; init; }

    public string? ActiveDaemonPath { get; init; }

    public ILoopbackHttp? Http { get; init; }

    public Func<int, bool>? PidAlive { get; init; }
}

public static class PrestartFactsGatherer
{
    private const string CredLiveKey = "cred_live";
    private const int HeaderLength = 100;
    private const int UserVersionOffset = 60;
    private static readonly byte[] Magic = "SQLite format 3\0"u8.ToArray();

    public static async ValueTask<PrestartFacts> GatherAsync(DgPaths paths, GatherSeams seams, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(paths);
        ArgumentNullException.ThrowIfNull(seams);
        var gate = DbMigrateGate.IsOn(paths, seams.Env);
        var credLive = gate && ReadCredLive(paths.DgDbPath);
        return new PrestartFacts
        {
            Expected = PrestartStamp.Current,
            Stamp = PrestartStamp.Read(PrestartStamp.PathFor(paths)),
            DbUserVersion = ReadUserVersion(paths.DbPath),
            JobsVersion = ReadJobsVersion(paths.DaemonConfigPath),
            ActiveDaemon = await ReadActiveDaemonAsync(paths, seams, ct).ConfigureAwait(false),
            LegacyLayout = LegacyLayoutProbe.Exists(paths),
            MigrateGate = gate,
            CredLive = credLive,
            CredentialsUnfenced = credLive && ReadUnfenced(paths.CredentialsDbPath),
        };
    }

    private static bool ReadCredLive(string path)
    {
        try
        {
            return DgDb.DgDb.IsFlagSet(path, CredLiveKey);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or SqliteException)
        {
            return false;
        }
    }

    private static bool ReadUnfenced(string path)
    {
        try
        {
            if (File.Exists(path) && new FileInfo(path).Length == 0)
                return true;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return false;
        }
        return ReadUserVersion(path) is { } version && version <= CredentialsDb.SchemaVersion;
    }

    private static int? ReadUserVersion(string path)
    {
        try
        {
            if (!File.Exists(path))
                return null;
            using var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            Span<byte> header = stackalloc byte[HeaderLength];
            if (stream.ReadAtLeast(header, HeaderLength, throwOnEndOfStream: false) < HeaderLength || !header[..Magic.Length].SequenceEqual(Magic))
                return null;
            return DaemonDb.HasPendingWal(path)
                ? DaemonDb.ReadThroughWal(path).UserVersion
                : BinaryPrimitives.ReadInt32BigEndian(header.Slice(UserVersionOffset, sizeof(int)));
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or SqliteException)
        {
            return null;
        }
    }

    private static double? ReadJobsVersion(string configPath) =>
        ConfigStore.ReadTolerant(configPath).TryGetProperty("jobsVersion", out var version) && version!.Kind == JsKind.Number
            ? version.AsNumber()
            : null;

    private static async ValueTask<ActiveDaemonFact?> ReadActiveDaemonAsync(DgPaths paths, GatherSeams seams, CancellationToken ct)
    {
        if (seams.Env.TryGetValue("DG_PATH_FENCE", out var fence) && !string.IsNullOrEmpty(fence))
            return null;
        var path = seams.ActiveDaemonPath ?? ActiveDaemonFile.PathFor(DgPathSeams.Current(seams.Env));
        if (ActiveDaemonFile.Read(path) is not { } record)
            return null;
        var alive = (seams.PidAlive ?? PidProbe.IsAlive)(record.Pid);
        var live = alive && await IsLiveAsync(record, seams.Http, ct).ConfigureAwait(false);
        return new ActiveDaemonFact(record, live, ActiveDaemonFile.SameStateDir(record.StateDir, paths.StateDir, OperatingSystem.IsWindows()));
    }

    private static Task<bool> IsLiveAsync(ActiveDaemonRecord record, ILoopbackHttp? http, CancellationToken ct) =>
        DaemonLiveness.IsLiveAsync(
            new DaemonHandle(record.Pid, record.Port, record.InstanceId, new DaemonVersions(record.Version, ChatFormat.ProtocolVersion)),
            http,
            ct
        );
}
