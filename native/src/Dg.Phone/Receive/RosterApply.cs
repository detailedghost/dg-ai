using Dg.Phone.Store;

namespace Dg.Phone.Receive;

public abstract record AApplyResult;

public sealed record ApplyRefused(string Reason) : AApplyResult;

public sealed record Applied(
    IReadOnlyList<string> Added,
    IReadOnlyList<string> Skipped,
    IReadOnlyList<string> Removed
) : AApplyResult;

public sealed record ClearedMachine(string Machine, IReadOnlyList<string> Removed);

public static class RosterApply
{
    public static ClearedMachine ClearMachine(PhoneDb db, string handleArg)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(handleArg);
        var handle = handleArg.StartsWith('+') ? handleArg[1..] : handleArg;
        var named = PhoneStore.FindContactByHandle(db, handle)
            ?? throw new PhoneStoreException($"no contact +{handle}");
        var machineNpub = named.OriginNpub ?? named.Npub;
        List<string> removed = [];
        foreach (var contact in PhoneStore.ListContacts(db))
        {
            if (contact.Via != "roster" || contact.OriginNpub != machineNpub)
                continue;
            db.RemoveContact(contact.Npub);
            removed.Add($"+{contact.Handle}");
        }
        db.ClearRosterSent(machineNpub);
        db.TakeHeldRoster(machineNpub);
        if (removed.Count > 0)
            PhoneStore.BumpAdmissionEpoch(db);
        var machine = PhoneStore.FindContactByNpub(db, machineNpub);
        return new ClearedMachine($"+{machine?.Handle ?? handle}", removed);
    }

    public static AApplyResult Apply(
        PhoneDb db,
        string senderNpub,
        IReadOnlyList<RosterAgent> agents,
        long now,
        IReadOnlySet<string> ownNpubs
    )
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(agents);
        ArgumentNullException.ThrowIfNull(ownNpubs);
        if (PhoneStore.FindContactByNpub(db, senderNpub) is not { } sender)
            return new ApplyRefused("stranger");
        if (sender.Via == "roster")
            return new ApplyRefused("imported");
        return db.Transaction(() => ApplyBody(db, senderNpub, sender, agents, now, ownNpubs));
    }

    private static Applied ApplyBody(
        PhoneDb db,
        string senderNpub,
        ContactRecord sender,
        IReadOnlyList<RosterAgent> agents,
        long now,
        IReadOnlySet<string> ownNpubs
    )
    {
        List<string> added = [];
        List<string> skipped = [];
        HashSet<string> wanted = new(StringComparer.OrdinalIgnoreCase);
        foreach (var agent in agents)
        {
            if (agent.Npub == senderNpub || ownNpubs.Contains(agent.Npub))
            {
                skipped.Add(agent.Handle);
                continue;
            }
            wanted.Add(agent.Npub);
            var byNpub = PhoneStore.FindContactByNpub(db, agent.Npub);
            var byHandle = PhoneStore.FindContactByHandle(db, agent.Handle);
            if (byHandle is not null && byHandle.Npub != agent.Npub)
            {
                skipped.Add(agent.Handle);
                continue;
            }
            if (byNpub is not null)
            {
                if (byNpub.OriginNpub != senderNpub)
                {
                    skipped.Add(agent.Handle);
                    continue;
                }
                if (byNpub.Handle != agent.Handle && byHandle is null)
                    PhoneStore.AddContact(
                        db,
                        byNpub with
                        {
                            Handle = agent.Handle,
                            OriginNpub = senderNpub,
                            Runtime = agent.Runtime ?? byNpub.Runtime,
                        }
                    );
                continue;
            }
            var inserted = PhoneStore.InsertNewContact(
                db,
                new ContactRecord(
                    agent.Npub,
                    agent.Handle,
                    sender.Relays,
                    sender.KeyId,
                    now,
                    "roster",
                    null,
                    senderNpub,
                    agent.Runtime
                )
            );
            if (inserted)
                added.Add(agent.Handle);
            else
                skipped.Add(agent.Handle);
        }
        List<string> removed = [];
        foreach (var contact in PhoneStore.ListContacts(db))
        {
            if (
                contact.Via != "roster"
                || contact.OriginNpub != senderNpub
                || wanted.Contains(contact.Npub)
            )
                continue;
            db.RemoveContact(contact.Npub);
            removed.Add(contact.Handle);
        }
        if (added.Count > 0 || removed.Count > 0)
            PhoneStore.BumpAdmissionEpoch(db);
        return new Applied(added, skipped, removed);
    }
}
