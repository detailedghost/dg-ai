using System.Text;
using Dg.Daemon.Runtime;
using Dg.Daemon.State;

namespace Dg.Daemon.Jobs;

public enum RefreshSourceKind
{
    Found,
    NoSource,
    EnvFailed,
}

/// <summary>Finds the recorded source of one credential of a job and the base environment of the job.</summary>
public sealed record ResolveRefreshSource(long RequestId, JobEntry Job, string Name, string Rest) : IDaemonEffect;

/// <summary>Whether the credential has a recorded source and the job environment can be built.</summary>
public sealed record RefreshSourceResolved(long RequestId, string Name, JobEntry Job, RefreshSourceKind Kind) : IDaemonMessage
{
    public SecretSource? Source { get; init; }

    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("RequestId = ").Append(RequestId).Append(", Name = ").Append(Name).Append(", Kind = ").Append(Kind);
        return true;
    }
}

/// <summary>Runs the aws program of one source in the job environment, which the interpreter builds; the result posts as RefreshFetched.</summary>
public sealed record FetchRefreshSecret(long RequestId, string Name, JobEntry Job, SecretSource Source) : IDaemonEffect, IQuietEffect
{
    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("RequestId = ").Append(RequestId).Append(", Name = ").Append(Name);
        return true;
    }
}

public sealed record RefreshFetched(long RequestId, string Name, string Job, string? Key, SecretFetchResult Result) : IDaemonMessage;

/// <summary>A service API refresh after the body checks; the config fact carries the jobs table.</summary>
public sealed record ServiceRefreshRequested(long RequestId, string Prefix, string Name, string Job) : IDaemonMessage;

/// <summary>readBoundCredentials of runNow, before the row of a run on request is made.</summary>
public sealed record CheckJobCredentials(long RequestId, JobEntry Job) : IDaemonEffect;

public sealed record JobCredentialsChecked(long RequestId, JobEntry Job, string? Error) : IDaemonMessage;
