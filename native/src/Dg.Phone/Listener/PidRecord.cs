namespace Dg.Phone.Listener;

public sealed record KeyPub(string Id, string Pub);

public sealed record PidHook(IReadOnlyList<string> Argv, long TimeoutS);

public sealed record PidRecord(
    int Pid,
    long Since,
    PidHook? Hook,
    IReadOnlyList<string> Relays,
    string Keys,
    IReadOnlyList<KeyPub> KeyPubs,
    string Version
);
