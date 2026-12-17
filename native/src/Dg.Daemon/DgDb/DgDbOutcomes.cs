namespace Dg.Daemon.DgDb;

public sealed record DgDbDomain(string Name, int Version);

public abstract record ADgDbOpenOutcome;

public sealed record DgDbAbsent : ADgDbOpenOutcome;

public sealed record DgDbOpened(DgDb Db) : ADgDbOpenOutcome;

public abstract record ADgDbMeta;

public sealed record DgDbBlob(byte[] Value) : ADgDbMeta;

public sealed record DgDbText(string Value) : ADgDbMeta;
