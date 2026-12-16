using Dg.Core.Files;
using Dg.Daemon.Commands.Cli;
using Dg.Daemon.Errors;
using Dg.Daemon.Jobs;

namespace Dg.Daemon.Commands;

/// <summary>Port of logsVerb of commands/jobs.ts and runJobLogs of commands/job-logs.ts.</summary>
public static class JobLogsVerb
{
    private const long DefaultLines = 40;
    private static readonly TimeSpan FollowPoll = TimeSpan.FromMilliseconds(500);

    public static async Task RunAsync(JobHost host, CliResult.Matched parsed, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(host);
        ArgumentNullException.ThrowIfNull(parsed);
        var name = parsed.Arguments[0];
        if (!JobSupport.IsInTable(JobSupport.ReadTable(host), name))
            throw JobVerbs.NotFound(name);
        var count = LineCount(EntryFlags.Value(parsed, "lines"));
        var follow = EntryFlags.Flag(parsed, "follow");
        var path = JobLauncher.LogFile(host.Paths.LogDir, name);
        var start = LogPosition.Missing;
        LogTailRead? tail;
        try
        {
            tail = LogTail.Read(path, count);
        }
        catch (Exception missing) when (missing is FileNotFoundException or DirectoryNotFoundException)
        {
            tail = null;
        }
        if (tail is not null)
        {
            Print(host, tail.Lines);
            start = tail.Position;
        }
        else if (follow)
        {
            host.Warn($"waiting for {path}");
        }
        else
        {
            throw new DaemonCliException($"no log for job \"{name}\" yet: {path}");
        }
        if (!follow)
            return;
        using var interrupted = CancellationTokenSource.CreateLinkedTokenSource(ct);
        using (host.OnInterrupt(interrupted.Cancel))
            await LogTail.FollowAsync(path, start, lines => Print(host, lines), FollowPoll, host.Delay, interrupted.Token).ConfigureAwait(false);
    }

    private static void Print(JobHost host, IReadOnlyList<string> lines)
    {
        var output = host.Lifecycle.Output;
        foreach (var line in lines)
            output.WriteLine(line);
        output.Flush();
    }

    private static long LineCount(string? text)
    {
        if (text is null)
            return DefaultLines;
        if (text.Length == 0)
            throw LinesRule();
        long count = 0;
        foreach (var c in text)
        {
            if (c is < '0' or > '9')
                throw LinesRule();
            count = count > (long.MaxValue - 9) / 10 ? long.MaxValue : count * 10 + (c - '0');
        }
        return count >= 1 ? count : throw LinesRule();
    }

    private static DaemonCliException LinesRule() => new("--lines must be a whole number of 1 or more");
}
