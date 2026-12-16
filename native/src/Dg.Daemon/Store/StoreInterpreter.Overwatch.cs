using System.Buffers;
using System.Security.Cryptography;
using System.Text;
using Dg.Core.Json;
using Dg.Daemon.Crypto;
using Dg.Daemon.State;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Store;

public sealed partial class StoreInterpreter
{
    private const string LaneChatDomain = "overwatch-chat";
    private const string LaneTaskDomain = "overwatch-task";
    private const string LaneMrDomain = "overwatch-mr";
    private const string LaneEtaDomain = "overwatch-eta";
    private const string LaneNextDomain = "overwatch-next";
    private const string LaneUrlDomain = "overwatch-url";
    private const string LanePublisherDomain = "overwatch-publisher";
    private const string MergeMrDomain = "overwatch-merge-mr";
    private const string MergeTitleDomain = "overwatch-merge-title";
    private const string GoLiveDomain = "overwatch-go-live";
    private const string GoNoGoDomain = "overwatch-go-no-go";
    private const string LaunchRowId = "launch";
    private const string CommandArgvDomain = "command-argv";
    private const string CommandStdoutDomain = "command-stdout";
    private const string CommandStderrDomain = "command-stderr";

    internal static byte[] BlindIndexKey(ReadOnlySpan<byte> dataKey) => HMACSHA256.HashData(dataKey, "dg-overwatch-blind-index"u8);

    private IDaemonMessage? RunOverwatch(IStoreEffect effect) =>
        effect switch
        {
            ReadOverwatchBoard read => new OverwatchBoardRead(Board(read.At)),
            UpsertOverwatchLane upsert => Acked(upsert, () => Upsert(upsert.Lane)),
            RemoveOverwatchLane remove => new OverwatchLaneRemoved(Db.RemoveLane(BlindIndex(LaneChatDomain, remove.Chat))),
            AddOverwatchMerge merge => Acked(merge, () => AddMerge(merge)),
            SetOverwatchLaunch launch => Acked(launch, () => SetLaunch(launch)),
            InsertCommandInvocation insert => InsertInvocation(insert),
            UpdateCommandInvocationResult update => Acked(update, () => UpdateInvocation(update)),
            _ => null,
        };

    private string BlindIndex(string domain, string value)
    {
        var bytes = Encoding.UTF8.GetBytes($"{domain}\0{value}");
        return Convert.ToHexStringLower(HMACSHA256.HashData(_blindIndexKey, bytes));
    }

    private byte[] OverwatchAad(string domain, string rowId) => AadFor(domain, StoreSessionIds.Overwatch, rowId);

    private Envelope SealOverwatch(string domain, string rowId, string value) => _box.EncryptRecord(value, OverwatchAad(domain, rowId));

    private Envelope? SealOptional(string domain, string rowId, string? value) =>
        string.IsNullOrEmpty(value) ? null : SealOverwatch(domain, rowId, value);

    private string OpenOverwatch(string domain, string rowId, Envelope value) =>
        _box.DecryptText(value.Ciphertext, value.Nonce, value.Tag, OverwatchAad(domain, rowId));

    private string? OpenOptional(string domain, string rowId, Envelope? value) => value is null ? null : OpenOverwatch(domain, rowId, value);

    private void Upsert(OverwatchLane lane)
    {
        var key = BlindIndex(LaneChatDomain, lane.Chat);
        var chat = SealOverwatch(LaneChatDomain, key, lane.Chat);
        var task = SealOverwatch(LaneTaskDomain, key, lane.Task);
        var mr = SealOptional(LaneMrDomain, key, lane.Mr);
        var eta = SealOptional(LaneEtaDomain, key, lane.Eta);
        var next = SealOptional(LaneNextDomain, key, lane.Next);
        var url = SealOptional(LaneUrlDomain, key, lane.Url);
        var publisher = SealOverwatch(LanePublisherDomain, key, lane.Publisher);
        Db.UpsertLane(key, lane, new LaneEnvelopes(chat, task, mr, eta, next, url, publisher));
    }

    private void AddMerge(AddOverwatchMerge merge)
    {
        var id = BlindIndex(MergeMrDomain, merge.Mr);
        var mr = SealOverwatch(MergeMrDomain, id, merge.Mr);
        var title = SealOverwatch(MergeTitleDomain, id, merge.Title);
        var (start, _) = LocalDay(merge.At);
        Db.AddMerge(id, mr, title, DaemonDb.Iso(merge.At), start, ChatFormat.OverwatchMaxMerges);
    }

    private void SetLaunch(SetOverwatchLaunch launch)
    {
        var goLive = SealOverwatch(GoLiveDomain, LaunchRowId, launch.GoLive);
        var goNoGo = SealOptional(GoNoGoDomain, LaunchRowId, launch.GoNoGo);
        Db.SetLaunch(goLive, goNoGo);
    }

    private OverwatchBoard Board(DateTimeOffset at)
    {
        var lanes = new List<OverwatchLane>();
        foreach (var row in Db.ReadLanes())
        {
            lanes.Add(
                new OverwatchLane
                {
                    Chat = OpenOverwatch(LaneChatDomain, row.ChatKey, row.Chat),
                    Task = OpenOverwatch(LaneTaskDomain, row.ChatKey, row.Task),
                    Stage = row.Stage,
                    Mr = OpenOptional(LaneMrDomain, row.ChatKey, row.Mr),
                    Eta = OpenOptional(LaneEtaDomain, row.ChatKey, row.Eta),
                    Next = OpenOptional(LaneNextDomain, row.ChatKey, row.Next),
                    Url = OpenOptional(LaneUrlDomain, row.ChatKey, row.Url),
                    Kind = row.Kind,
                    Publisher = OpenOverwatch(LanePublisherDomain, row.ChatKey, row.Publisher),
                    UpdatedAt = row.UpdatedAt,
                }
            );
        }
        var (start, end) = LocalDay(at);
        var merges = new List<OverwatchMerge>();
        foreach (var row in Db.ReadMerges(start, end))
        {
            merges.Add(
                new OverwatchMerge
                {
                    Mr = OpenOverwatch(MergeMrDomain, row.Id, row.Mr),
                    Title = OpenOverwatch(MergeTitleDomain, row.Id, row.Title),
                    At = row.At,
                }
            );
        }
        var settings = Db.ReadSettings();
        var goLive = OpenOptional(GoLiveDomain, LaunchRowId, settings?.GoLive);
        var goNoGo = OpenOptional(GoNoGoDomain, LaunchRowId, settings?.GoNoGo);
        return new OverwatchBoard
        {
            GoLive = string.IsNullOrEmpty(goLive) ? null : goLive,
            GoNoGo = string.IsNullOrEmpty(goNoGo) ? null : goNoGo,
            Lanes = lanes,
            Merges = merges,
        };
    }

    private (string Start, string End) LocalDay(DateTimeOffset at)
    {
        var zone = _time.LocalTimeZone;
        var local = TimeZoneInfo.ConvertTime(at, zone).DateTime.Date;
        return (DaemonDb.Iso(LocalMidnight(local, zone)), DaemonDb.Iso(LocalMidnight(local.AddDays(1), zone)));
    }

    private static DateTimeOffset LocalMidnight(DateTime date, TimeZoneInfo zone)
    {
        var midnight = DateTime.SpecifyKind(date, DateTimeKind.Unspecified);
        while (zone.IsInvalidTime(midnight))
            midnight = midnight.AddMinutes(30);
        var offset = zone.IsAmbiguousTime(midnight) ? MaxOffset(zone.GetAmbiguousTimeOffsets(midnight)) : zone.GetUtcOffset(midnight);
        return new DateTimeOffset(midnight, offset);
    }

    private static TimeSpan MaxOffset(TimeSpan[] offsets)
    {
        var max = offsets[0];
        foreach (var offset in offsets)
        {
            if (offset > max)
                max = offset;
        }
        return max;
    }

    private CommandInvocationInserted InsertInvocation(InsertCommandInvocation insert)
    {
        var argv = _box.EncryptBytes(ArgvJson(insert.Argv), AadFor(CommandArgvDomain, insert.SessionId, insert.Id));
        var stdout = _box.EncryptRecord("", AadFor(CommandStdoutDomain, insert.SessionId, insert.Id));
        var stderr = _box.EncryptRecord("", AadFor(CommandStderrDomain, insert.SessionId, insert.Id));
        var seq = Db.InsertCommandInvocation(insert.SessionId, insert.Id, insert.At, argv, stdout, stderr, truncated: false, insert.Label);
        return new CommandInvocationInserted(insert.Id, seq);
    }

    private void UpdateInvocation(UpdateCommandInvocationResult update)
    {
        var stdout = _box.EncryptRecord(update.Stdout, AadFor(CommandStdoutDomain, update.SessionId, update.Id));
        var stderr = _box.EncryptRecord(update.Stderr, AadFor(CommandStderrDomain, update.SessionId, update.Id));
        Db.UpdateCommandInvocationResult(update.Seq, stdout, stderr, update.Truncated);
    }

    private static ReadOnlySpan<byte> ArgvJson(IReadOnlyList<string> argv)
    {
        var buffer = new ArrayBufferWriter<byte>(128);
        var writer = new JsJsonWriter(buffer);
        writer.BeginArray();
        foreach (var item in argv)
            writer.String(item);
        writer.EndArray();
        return buffer.WrittenSpan;
    }
}
