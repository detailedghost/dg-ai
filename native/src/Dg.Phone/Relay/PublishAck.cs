namespace Dg.Phone.Relay;

public readonly record struct PublishAck(bool Accepted, string Reason = "");
