namespace Dg.Phone.Direct.Offer;

public interface IDirectOffers
{
    void Offered(DirectOffer offer);
}

public sealed record DirectOffer(string From, string KeyId, string WrapId, long CreatedAt, DirectBody Body);
