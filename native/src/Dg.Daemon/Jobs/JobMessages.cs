using System.Text;
using Dg.Daemon.State;

namespace Dg.Daemon.Jobs;

/// <summary>Start one run of a scheduled job whose scheduled_jobs row is JobId.</summary>
public sealed record JobRunRequested(string Label, string JobId) : IDaemonMessage;

/// <summary>The one result of a run; Stdout holds the feed output up to the cap.</summary>
public sealed record JobRunFinished(string Label, long RunId, string Stdout, int ExitCode, bool TimedOut, bool OutputTruncated) : IDaemonMessage
{
    /// <summary>Set when the run never started; it is the recorded error.</summary>
    public string? FailureReason { get; init; }

    public string? ReadError { get; init; }

    private bool PrintMembers(StringBuilder builder)
    {
        builder
            .Append("Label = ")
            .Append(Label)
            .Append(", RunId = ")
            .Append(RunId)
            .Append(", ExitCode = ")
            .Append(ExitCode)
            .Append(", TimedOut = ")
            .Append(TimedOut)
            .Append(", OutputTruncated = ")
            .Append(OutputTruncated)
            .Append(", Bytes = ")
            .Append(Stdout.Length);
        return true;
    }
}

public sealed record JobTick : IDaemonMessage;

/// <summary>The stop jobs stage of shutdown.</summary>
public sealed record StopAllJobs : IDaemonMessage;
