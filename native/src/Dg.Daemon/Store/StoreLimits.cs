namespace Dg.Daemon.Store;

public static class StoreLimits
{
    public const int MessageRetentionRowLimit = 20_000;
    public const int DefaultClaimLeaseMs = 30_000;
    public const int HistoryTailBatchRows = 200;
    public const int HistoryPayloadBytes = 1_048_576;
    public const int AgentMessageRetentionDays = 7;
}

public static class StoreSessionIds
{
    public const string Scheduler = "__scheduler__";
    public const string Overwatch = "__overwatch__";
}
