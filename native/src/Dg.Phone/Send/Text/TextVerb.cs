using System.Text;
using System.Text.Json;
using Dg.Core.Abstractions;
using Dg.Core.Cli;
using Dg.Core.Redact;
using Dg.Phone.Cli;
using Dg.Phone.Crypto;
using Dg.Phone.Keys;
using Dg.Phone.Lifecycle;
using Dg.Phone.Listener;
using Dg.Phone.Local;
using Dg.Phone.Nostr;
using Dg.Phone.Receive;
using Dg.Phone.Relay;
using Dg.Phone.Send.Routes;
using Dg.Phone.Read;
using Dg.Phone.Store;
using Microsoft.Data.Sqlite;

namespace Dg.Phone.Send.Text;

internal sealed class TextVerb(TextSeams seams) : IPhoneVerb
{
    private static readonly string[] NotNativeOptions = ["image", "vault", "phi"];

    public async ValueTask<int> RunAsync(PhoneRun run, CancellationToken ct)
    {
        var parsed = run.Parsed;
        foreach (var name in NotNativeOptions)
        {
            if (parsed.Options.TryGetValue(name, out var given) && given.Source == OptionValue.Cli)
                return ExitCodes.NotNative;
        }
        if (parsed.Arguments.Count is < 1 or > 2)
            return ExitCodes.NotNative;
        try
        {
            return await SendAsync(run, parsed.Arguments[0], parsed.Arguments.Count > 1 ? parsed.Arguments[1] : null, ct).ConfigureAwait(false);
        }
        catch (Exception e) when (e is TextException or PhoneStoreException or NostrCryptoException or JsonException or SqliteException)
        {
            run.Error.WriteLine("dg agent: " + Redaction.Text(e.Message));
            run.Error.Flush();
            return 1;
        }
    }

    private async ValueTask<int> SendAsync(PhoneRun run, string handleArg, string? textArg, CancellationToken ct)
    {
        var (target, ext) = TextTarget.Split(handleArg);
        var asFlag = run.Parsed.Options.TryGetValue("as", out var asValue) && asValue.Source == OptionValue.Cli ? asValue.Value as string : null;
        var fromExt = TextTarget.SelfExtension(asFlag, run.Home.Env.GetValueOrDefault("DG_PHONE_AS"));
        var paths = run.Home.Paths;
        if (seams.OpenDb(paths) is not { } db)
            return ExitCodes.NotNative;
        using (db)
        {
            PhoneStore.RetryPendingCheckpoint(db);
            var keys = seams.Keys(paths, db);
            var (stale, loaded) = await StaleAsync(paths, keys, run.Version, ct).ConfigureAwait(false);
            if (stale)
                return ExitCodes.NotNative;
            var source = new KeySource(db, keys, loaded);
            return target.StartsWith('#')
                ? await SendRoomAsync(run, db, source, target, textArg, fromExt, ct).ConfigureAwait(false)
                : await SendOneAsync(run, db, source, target, ext, textArg, fromExt, ct).ConfigureAwait(false);
        }
    }

    private async ValueTask<(bool Stale, IReadOnlyList<KeyEntry> Loaded)> StaleAsync(
        Dg.Core.Paths.DgPaths paths,
        IKeySource keys,
        string version,
        CancellationToken ct
    )
    {
        if (!File.Exists(PidFile.PathIn(paths)))
            return (false, []);
        try
        {
            var loaded = await keys.LoadAllAsync(ct).ConfigureAwait(false);
            if (loaded.Unreadable.Count > 0)
                return (true, []);
            List<KeyPub> pubs = new(loaded.Keys.Count);
            foreach (var key in loaded.Keys)
                pubs.Add(new KeyPub(key.Id, key.Pub));
            return (StaleListener.Check(paths, version, pubs, seams.Verdict), loaded.Keys);
        }
        catch (Exception e) when (e is not (OperationCanceledException or OutOfMemoryException))
        {
            return (true, []);
        }
    }

    private sealed class KeySource(PhoneDb db, IKeySource keys, IReadOnlyList<KeyEntry> loaded)
    {
        public async ValueTask<byte[]?> LoadAsync(string id, CancellationToken ct)
        {
            try
            {
                foreach (var entry in loaded)
                {
                    if (entry.Id == id && db.GetKey(id) is { Nsec: null, InStore: 1 })
                        return entry.Secret;
                }
                return await keys.LoadAsync(id, ct).ConfigureAwait(false) is { Mode: KeyStoreMode.Store } found ? found.Secret : null;
            }
            catch (Exception e) when (e is not (OperationCanceledException or OutOfMemoryException))
            {
                return null;
            }
        }
    }

    private async ValueTask<string> BodyAsync(string? textArg, CancellationToken ct)
    {
        var body = textArg == "-" ? await seams.ReadStdin(ct).ConfigureAwait(false) : textArg;
        if (body is not null && textArg == "-" && body.EndsWith('\n'))
            body = body[..^1];
        return string.IsNullOrEmpty(body) ? throw new TextException("message text is empty") : body;
    }

    private async ValueTask<int> SendOneAsync(
        PhoneRun run,
        PhoneDb db,
        KeySource keys,
        string target,
        string? ext,
        string? textArg,
        string? fromExt,
        CancellationToken ct
    )
    {
        var handle = TextTarget.NormalizeHandle(target);
        var contact = PhoneStore.FindContactByHandle(db, handle) ?? throw new TextException($"no contact +{handle}");
        if (await keys.LoadAsync(contact.KeyId, ct).ConfigureAwait(false) is not { } secret)
            return ExitCodes.NotNative;
        var body = await BodyAsync(textArg, ct).ConfigureAwait(false);
        var contactPub = PhoneStore.PubkeyHex(contact.Npub);
        var wrapper = new GiftWrapper(seams.Time);
        var wrap = wrapper.WrapTagged(WrapDrafts.Chat(body, new SendRoute(ext, fromExt)), secret, contactPub);
        await using var session = await Session.OpenAsync(seams, db, run, ct).ConfigureAwait(false);
        var outcome = await session.Sender
            .SendAsync(new WrapRequest(wrap, contact.Npub, contact.Relays, true), ct)
            .ConfigureAwait(false);
        var report = outcome.Report;
        if (!report.ShouldSaveOutgoing)
            throw new TextException(Rejected(report));
        var senderNpub = Nip19.EncodeNpub(Schnorr.GetPublicKey(secret));
        var saved = TrySave(db, new MessageWrite(wrap.Id!, "out", Now(), senderNpub, contact.Npub, body, 0, Ext: fromExt, PeerExt: ext));
        var shown = ext is null ? $"+{handle}" : $"+{handle}/{ext}";
        var json = new StringBuilder("{\"handle\":")
            .Append(SettingsJson.Quote(shown))
            .Append(",\"id\":")
            .Append(SettingsJson.Quote(wrap.Id!));
        AppendReport(json, report);
        json.Append(",\"delivered\":false,\"via\":").Append(SettingsJson.Quote(outcome.Via)).Append('}');
        Print(run, json.ToString());
        return saved ? 0 : SaveFailed(run);
    }

    private async ValueTask<int> SendRoomAsync(
        PhoneRun run,
        PhoneDb db,
        KeySource keys,
        string target,
        string? textArg,
        string? fromExt,
        CancellationToken ct
    )
    {
        var handle = TextTarget.ThreadHandle(target);
        var thread = db.GetThreadByHandle(handle) ?? throw new TextException($"no group {handle}");
        if (await keys.LoadAsync(thread.KeyId, ct).ConfigureAwait(false) is not { } secret)
            return ExitCodes.NotNative;
        var body = await BodyAsync(textArg, ct).ConfigureAwait(false);
        var selfPub = Convert.ToHexStringLower(Schnorr.GetPublicKey(secret));
        var selfNpub = Nip19.EncodeNpub(Convert.FromHexString(selfPub));
        List<RoomMember> recipients = [];
        Dictionary<string, IReadOnlyList<string>> cards = new(StringComparer.Ordinal);
        foreach (var npub in db.ListThreadMemberNpubs(thread.Id))
        {
            if (npub == selfNpub)
                continue;
            var contact =
                PhoneStore.FindContactByNpub(db, npub)
                ?? throw new TextException($"group member {npub[..Math.Min(16, npub.Length)]} is not a contact");
            recipients.Add(new RoomMember($"+{contact.Handle}", npub, PhoneStore.PubkeyHex(npub), false));
            cards[npub] = contact.Relays;
        }
        recipients.Add(new RoomMember($"+{PhoneStore.ResolvedSelfName(db)}", selfNpub, selfPub, true));
        cards[selfNpub] = PhoneStore.ReadRelays(db);
        List<string> otherPubs = [];
        foreach (var member in recipients)
        {
            if (!member.Self)
                otherPubs.Add(member.Pub);
        }
        var createdAt = Now();
        var wrapper = new GiftWrapper(seams.Time);
        var rumor = wrapper.Rumor(
            WrapDrafts.Room(body, otherPubs, thread.Subject, handle[1..], fromExt),
            secret,
            createdAt
        );
        await using var session = await Session.OpenAsync(seams, db, run, ct).ConfigureAwait(false);
        var sent = await RoomFanout
            .SendAsync(
                wrapper,
                secret,
                rumor,
                recipients,
                (member, wrap, token) => session.Sender.SendAsync(new WrapRequest(wrap, member.Npub, cards[member.Npub], true), token),
                ct
            )
            .ConfigureAwait(false);
        var members = sent.Members;
        var behind = new List<string>();
        var kept = false;
        var peers = 0;
        var peersConfirmed = true;
        foreach (var report in members)
        {
            kept |= report.RelaysOk.Count > 0 || report.RelaysUnconfirmed.Count > 0;
            if (report.Member.Self)
                continue;
            peers++;
            if (report.RelaysOk.Count == 0)
            {
                behind.Add(report.Member.Handle);
                peersConfirmed = false;
            }
        }
        var saved =
            !kept
            || TrySave(db, new MessageWrite(sent.RumorId, "out", createdAt, selfNpub, selfNpub, body, 0, ThreadId: thread.Id, PeerExt: fromExt));
        var succeeded = peers > 0 && peersConfirmed;
        var selfOk = members.Any(static m => m.Member.Self && m.RelaysOk.Count > 0);
        var json = new StringBuilder("{\"handle\":")
            .Append(SettingsJson.Quote(handle))
            .Append(",\"id\":")
            .Append(SettingsJson.Quote(sent.RumorId))
            .Append(",\"members\":[");
        for (var i = 0; i < members.Count; i++)
        {
            var member = members[i];
            if (i > 0)
                json.Append(',');
            json.Append("{\"handle\":").Append(SettingsJson.Quote(member.Member.Handle)).Append(",\"npub\":").Append(SettingsJson.Quote(member.Member.Npub));
            AppendLists(json, member.RelaysOk, member.RelaysUnconfirmed, member.RelaysFailed);
            json.Append(",\"via\":").Append(member.Via is null ? "null" : SettingsJson.Quote(member.Via)).Append('}');
        }
        json.Append("],\"behind\":").Append(SettingsJson.Array(behind)).Append(",\"self_ok\":").Append(selfOk ? "true" : "false").Append(",\"delivered\":false}");
        if (!succeeded)
        {
            if (kept)
                Print(run, json.ToString());
            if (!saved)
                SaveFailed(run);
            throw new TextException(
                behind.Count > 0 ? $"members behind: {string.Join(", ", behind)}" : FormatBehind(members, behind)
            );
        }
        Print(run, json.ToString());
        return saved ? 0 : SaveFailed(run);
    }

    private static bool TrySave(PhoneDb db, MessageWrite row)
    {
        try
        {
            if (db.AddMessage(row))
                return true;
        }
        catch (SqliteException) { }
        try
        {
            return db.GetMessage(row.Id) is not null;
        }
        catch (SqliteException)
        {
            return false;
        }
    }

    private static int SaveFailed(PhoneRun run)
    {
        run.Error.WriteLine("dg agent: the message was sent but could not be saved");
        run.Error.Flush();
        return 1;
    }

    private long Now() => seams.Time.GetUtcNow().ToUnixTimeSeconds();

    private void Print(PhoneRun run, string json)
    {
        var written = Task.Factory.StartNew(
            () => ReadHost.Write(run, json + "\n"),
            CancellationToken.None,
            TaskCreationOptions.LongRunning,
            TaskScheduler.Default
        );
        try
        {
            if (written.Wait(seams.PrintWait))
                return;
        }
        catch (AggregateException e) when (e.InnerException is IOException) { }
        run.Error.WriteLine("dg agent: the message was sent but its result could not be printed; do not send it again");
        run.Error.Flush();
    }

    private static string Rejected(PublishReport report) =>
        report.Failed.Count == 0
            ? "no relay accepted the message"
            : "no relay accepted the message: " + string.Join("; ", report.Failed.Select(static f => $"{f.Relay}: {f.Reason}"));

    private static string FormatBehind(IReadOnlyList<MemberReport> members, List<string> behind)
    {
        List<string> details = [];
        foreach (var member in members)
        {
            List<string> parts = [];
            parts.AddRange(member.RelaysOk.Select(static r => $"{r} ok"));
            parts.AddRange(member.RelaysUnconfirmed.Select(static r => $"{r} unconfirmed"));
            parts.AddRange(member.RelaysFailed.Select(static f => $"{f.Relay} failed: {f.Reason}"));
            details.Add($"{member.Member.Handle}: {(parts.Count == 0 ? "no relay" : string.Join(", ", parts))}");
        }
        return $"not every member confirmed the message; behind: {string.Join(", ", behind)} ({string.Join("; ", details)})";
    }

    private static void AppendReport(StringBuilder json, PublishReport report) =>
        AppendLists(json, report.Ok, report.Unconfirmed, report.Failed);

    private static void AppendLists(
        StringBuilder json,
        IReadOnlyList<string> ok,
        IReadOnlyList<string> unconfirmed,
        IReadOnlyList<RelayFailure> failed
    )
    {
        json.Append(",\"relays_ok\":").Append(SettingsJson.Array(ok)).Append(",\"relays_unconfirmed\":").Append(SettingsJson.Array(unconfirmed)).Append(",\"relays_failed\":[");
        for (var i = 0; i < failed.Count; i++)
        {
            if (i > 0)
                json.Append(',');
            json.Append("{\"relay\":").Append(SettingsJson.Quote(failed[i].Relay)).Append(",\"reason\":").Append(SettingsJson.Quote(failed[i].Reason)).Append('}');
        }
        json.Append(']');
    }

    private sealed class Session : IAsyncDisposable
    {
        private readonly IRelayPool _pool;

        private Session(IRelayPool pool, TextWrapSender sender)
        {
            _pool = pool;
            Sender = sender;
        }

        public TextWrapSender Sender { get; }

        public static async ValueTask<Session> OpenAsync(TextSeams seams, PhoneDb db, PhoneRun run, CancellationToken ct)
        {
            var root = run.Home.Paths.PhoneRoot;
            var overridden = !string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable(PublishConfirm.EnvName))
                || !string.IsNullOrWhiteSpace(run.Home.Env.GetValueOrDefault(PublishConfirm.EnvName));
            var listener = overridden ? null : await seams.Connect(root, ct).ConfigureAwait(false);
            var pool = seams.CreatePool(seams.Time);
            var router = WrapRouter.Create(new RelayRoute(pool, db, () => PhoneStore.ReadRelays(db), seams.Time));
            var confirm = PublishConfirm.Resolve(Environment.GetEnvironmentVariable(PublishConfirm.EnvName), PhoneStore.ReadPublishConfirm(db));
            return new Session(pool, new TextWrapSender(listener, token => seams.Connect(root, token), router, seams.ListenerLimit, confirm));
        }

        public async ValueTask DisposeAsync()
        {
            await Sender.DisposeAsync().ConfigureAwait(false);
            await _pool.FlushAsync(RelayTimings.Connect).ConfigureAwait(false);
            if (_pool is IAsyncDisposable disposable)
                await disposable.DisposeAsync().ConfigureAwait(false);
        }
    }
}
