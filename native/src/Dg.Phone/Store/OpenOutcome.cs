namespace Dg.Phone.Store;

public abstract record AOpenOutcome;

public sealed record Opened(PhoneDb Db) : AOpenOutcome;

public sealed record NotNative(string Reason) : AOpenOutcome;
