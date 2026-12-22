using Dg.Phone.Direct.Offer;
using Dg.Phone.Store;

namespace Dg.Phone.Receive;

public sealed record InboxOptions
{
    public required PhoneDb Db { get; init; }

    public required TimeProvider Time { get; init; }

    public required Presence Presence { get; init; }

    public RosterService? Rosters { get; init; }

    public IPhiVault PhiVault { get; init; } = UnavailablePhiVault.Instance;

    public Action<string>? Log { get; init; }

    public IDirectOffers? DirectOffers { get; init; }

    public Action? OnMail { get; init; }

    public Action<ControlRumor>? OnFileRequest { get; init; }
}
