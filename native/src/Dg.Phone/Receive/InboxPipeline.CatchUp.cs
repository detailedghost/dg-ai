using Dg.Phone.Nostr;
using Dg.Phone.Relay;

namespace Dg.Phone.Receive;

public sealed partial class InboxPipeline
{
    private sealed class CatchUpSession(InboxPipeline owner, Gate snapshot) : ICatchUpSession
    {
        public CaughtUp Apply(
            IReadOnlyList<OpenedWrap> batch,
            IReadOnlyList<KeyEntry> keys,
            long startedAt
        )
        {
            ArgumentNullException.ThrowIfNull(batch);
            ArgumentNullException.ThrowIfNull(keys);
            lock (owner._state)
            {
                var chosen = owner.Choose(batch, keys, startedAt, snapshot);
                var (stored, added) = owner.ApplyCaught(chosen, keys);
                List<string> remembered = new(chosen.Messages.Count + chosen.Skipped.Count);
                foreach (var message in chosen.Messages)
                    remembered.Add(message.Id);
                remembered.AddRange(chosen.Skipped);
                return new CaughtUp(
                    remembered,
                    stored,
                    [.. chosen.Controls.Select(static control => control.WrapId)]
                )
                {
                    AddedContact = added,
                };
            }
        }
    }

    private sealed class Chosen
    {
        public List<Message> Messages { get; } = [];

        public List<NewContact> NewContacts { get; } = [];

        public Dictionary<string, Reaccept> ReacceptByMessageId { get; } =
            new(StringComparer.Ordinal);

        public List<HeldThread> Held { get; } = [];

        public List<ControlRumor> Controls { get; } = [];

        public List<string> Skipped { get; } = [];
    }

    private Chosen Choose(
        IReadOnlyList<OpenedWrap> batch,
        IReadOnlyList<KeyEntry> keys,
        long startedAt,
        Gate gate
    )
    {
        var ownPubs = Classifier.PubsOf(keys);
        var chosen = new Chosen();
        List<OpenedWrap> direct = [];
        List<OpenedWrap> deferred = [];
        foreach (var item in batch)
        {
            var kind = item.Rumor.Kind;
            if (kind == NostrKinds.Roster)
            {
                chosen.Controls.Add(Classifier.ControlOf(item.Wrap, item.Rumor, item.Key));
                chosen.Skipped.Add(item.Wrap.Id!);
                continue;
            }
            if (kind is not (NostrKinds.Chat or NostrKinds.FileMessage))
                continue;
            var view = ThreadRules.Classify(
                item.Rumor,
                ownPubs,
                gate.Contacts,
                startedAt,
                item.Key.Id,
                item.Key.Pub
            );
            if (view is null)
                direct.Add(item);
            else if (view is { Kind: ThreadKind.Drop, Reason: DropReason.NoMatch })
                deferred.Add(item);
            else
                KeepThread(chosen, item, view);
        }
        var current = gate;
        var outcome = AdmitPasses.Run<OpenedWrap, Admitted, Dropped>(direct, item =>
        {
            var decided = Admission.Decide(item.Wrap, item.Rumor, item.Key.Id, current, startedAt);
            if (decided.Admitted is not { } admitted)
                return AdmitDecision<Admitted, Dropped>.Reject(
                    new Dropped(item.Wrap.Id!, decided.Drop!.Value, decided.PubkeyPrefix),
                    decided.Retry
                );
            current = admitted.Gate;
            return AdmitDecision<Admitted, Dropped>.Admit(
                admitted,
                admitted.NewContact is not null
            );
        });
        foreach (var drop in outcome.Drops)
            LogDrop(drop);
        foreach (var admitted in outcome.Admitted)
        {
            chosen.Messages.Add(admitted.Message);
            if (admitted.NewContact is { } added)
                chosen.NewContacts.Add(added);
            if (admitted.Reaccept is { } reaccept)
                chosen.ReacceptByMessageId[admitted.Message.Id] = reaccept;
        }
        foreach (var item in deferred)
        {
            var view = ThreadRules.Classify(
                item.Rumor,
                ownPubs,
                current.Contacts,
                startedAt,
                item.Key.Id,
                item.Key.Pub
            );
            if (view is not null)
                KeepThread(chosen, item, view);
        }
        SortByTime(chosen.Messages);
        return chosen;
    }

    private void KeepThread(Chosen chosen, OpenedWrap item, ThreadView view)
    {
        var wrapId = item.Wrap.Id!;
        switch (view.Kind)
        {
            case ThreadKind.Hold:
                chosen.Held.Add(view.ToHeld());
                chosen.Skipped.Add(wrapId);
                break;
            case ThreadKind.Message:
                chosen.Messages.Add(
                    view.ToMessage(view.KeyId ?? item.Key.Id) with
                    {
                        WrapId = wrapId,
                    }
                );
                chosen.Skipped.Add(wrapId);
                break;
            default:
                LogDrop(new Dropped(wrapId, view.Reason ?? DropReason.TooOld, view.PubkeyPrefix));
                break;
        }
    }

    private (List<string> Stored, bool AddedContact) ApplyCaught(Chosen chosen, IReadOnlyList<KeyEntry> keys)
    {
        Dictionary<string, NewContact> newContactByNpub = new(StringComparer.Ordinal);
        foreach (var added in chosen.NewContacts)
            newContactByNpub[added.Npub] = added;
        List<string> freshContacts = [];
        List<string> storedWraps = [];
        HashSet<string> refused = new(StringComparer.Ordinal);
        foreach (var held in chosen.Held)
            HoldThread(held, NowSeconds());
        foreach (var message in chosen.Messages)
        {
            if (message.Thread is not null)
            {
                var kept = AdmitMessage(message, keys, null, null);
                if (kept == AdmitStore.Stored)
                    _presence.Stored(message);
                if (kept is AdmitStore.Stored or AdmitStore.Duplicate)
                    storedWraps.Add(message.WrapId!);
                continue;
            }
            if (refused.Contains(message.From))
                continue;
            newContactByNpub.TryGetValue(message.From, out var arrived);
            if (!message.Call)
                arrived = null;
            chosen.ReacceptByMessageId.TryGetValue(message.Id, out var reaccept);
            var stored = AdmitMessage(message, keys, arrived, reaccept);
            if (stored == AdmitStore.Rejected)
                refused.Add(message.From);
            if (stored is AdmitStore.Stored or AdmitStore.Duplicate)
                storedWraps.Add(message.Id);
            if (stored != AdmitStore.Stored)
                continue;
            _presence.Stored(message);
            if (arrived is not null)
                freshContacts.Add(arrived.Npub);
        }
        RememberAdmission();
        _options.OnMail?.Invoke();
        if (_options.Rosters is { } rosters)
            _background.Run(() =>
                rosters.SettleCaughtAsync(chosen.Controls, freshContacts, CancellationToken.None)
            );
        return (storedWraps, freshContacts.Count > 0);
    }

    private static void SortByTime(List<Message> messages)
    {
        var ordered = new (Message Message, int Index)[messages.Count];
        for (var i = 0; i < ordered.Length; i++)
            ordered[i] = (messages[i], i);
        Array.Sort(ordered, static (left, right) =>
            left.Message.Ts != right.Message.Ts
                ? left.Message.Ts.CompareTo(right.Message.Ts)
                : left.Index.CompareTo(right.Index)
        );
        for (var i = 0; i < ordered.Length; i++)
            messages[i] = ordered[i].Message;
    }
}
