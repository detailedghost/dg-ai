using Dg.Phone.Direct.Offer;

namespace Dg.Phone.Receive;

public abstract record AClassified;

public sealed record ClassifiedAdmitted(Admitted Admitted) : AClassified;

public sealed record ClassifiedDropped(Dropped Drop) : AClassified;

public sealed record ClassifiedProbe : AClassified;

public sealed record ClassifiedHeld(HeldThread Held) : AClassified;

public sealed record ClassifiedControl(ControlRumor Control) : AClassified;

public sealed record ClassifiedDirectOffer(DirectRumor Offer) : AClassified;
