using Dg.Phone.Nostr;
using Dg.Phone.Relay;

namespace Dg.Phone.Send;

internal sealed record RoomMember(string Handle, string Npub, string Pub, bool Self);

internal sealed record MemberReport(
    RoomMember Member,
    IReadOnlyList<string> RelaysOk,
    IReadOnlyList<string> RelaysUnconfirmed,
    IReadOnlyList<RelayFailure> RelaysFailed,
    string? Via
);

internal sealed record RoomSend(string RumorId, IReadOnlyList<MemberReport> Members);

internal static class RoomFanout
{
    public const int Concurrency = 4;

    public static async ValueTask<RoomSend> SendAsync(
        GiftWrapper wrapper,
        byte[] senderSecret,
        NostrEvent rumor,
        IReadOnlyList<RoomMember> recipients,
        Func<RoomMember, NostrEvent, CancellationToken, ValueTask<WrapOutcome>> send,
        CancellationToken cancellationToken
    )
    {
        var members = new MemberReport[recipients.Count];
        var next = -1;
        var workers = new Task[Math.Min(Concurrency, recipients.Count)];
        for (var w = 0; w < workers.Length; w++)
        {
            workers[w] = Task.Run(
                async () =>
                {
                    while (Interlocked.Increment(ref next) is var index && index < members.Length)
                    {
                        members[index] = await SendOneAsync(
                            wrapper,
                            senderSecret,
                            rumor,
                            recipients[index],
                            send,
                            cancellationToken
                        );
                    }
                },
                CancellationToken.None
            );
        }
        await Task.WhenAll(workers);
        return new RoomSend(rumor.Id!, members);
    }

    private static async Task<MemberReport> SendOneAsync(
        GiftWrapper wrapper,
        byte[] senderSecret,
        NostrEvent rumor,
        RoomMember member,
        Func<RoomMember, NostrEvent, CancellationToken, ValueTask<WrapOutcome>> send,
        CancellationToken cancellationToken
    )
    {
        try
        {
            var wrap = wrapper.WrapRumor(rumor, senderSecret, member.Pub);
            var outcome = await send(member, wrap, cancellationToken).ConfigureAwait(false);
            return new MemberReport(
                member,
                outcome.Report.Ok,
                outcome.Report.Unconfirmed,
                outcome.Report.Failed,
                outcome.Via
            );
        }
        catch (Exception e) when (e is not OutOfMemoryException && !(e is OperationCanceledException && cancellationToken.IsCancellationRequested))
        {
            return new MemberReport(member, [], [], [new RelayFailure("", e.Message)], null);
        }
    }
}
