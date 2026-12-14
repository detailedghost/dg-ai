using System.Buffers;
using System.Text.Json;
using Dg.Daemon.Host;
using Dg.Daemon.Services;
using Dg.Daemon.State;
using Dg.Daemon.Store;

namespace Dg.Daemon.Jobs;

/// <summary>One row of GET /jobs: a ServiceStatus, or a ScheduledStatus when Scheduled is true.</summary>
internal sealed record JobStatusRow(string Label, string State, string LogFile)
{
    public int? Pid { get; init; }

    public int Restarts { get; init; }

    public string? StartedAt { get; init; }

    public string? LastExit { get; init; }

    public string? Error { get; init; }

    public bool Scheduled { get; init; }

    public string? NextRunAt { get; init; }

    public string? LastRunAt { get; init; }
}

/// <summary>The ServiceStatus and ScheduledStatus rows of supervisor.ts, runner.ts and control.ts.</summary>
internal static class JobStatusJson
{
    public static JobStatusRow Service(DaemonState state, string label, MessageFacts? facts = null)
    {
        var logFile = JobLauncher.LogFile(state.Jobs.LogDir, label);
        if (state.Services.Get(label) is { } entry)
            return new(label, ServicesReducer.Wire(entry.State), logFile)
            {
                Pid = entry.Pid,
                Restarts = entry.Restarts,
                StartedAt = entry.StartedAt is { } at ? JobSchedule.Iso(at) : null,
                LastExit = entry.LastExit,
            };
        if (facts is { } known && JobTable.Find(JobTable.Continuous(known, state.Jobs.Zone), label) is RejectedJob rejected)
            return new(label, "invalid", logFile) { Error = rejected.Error };
        return new(label, "stopped", logFile);
    }

    public static JobStatusRow Scheduled(DaemonState state, ParsedJob parsed, JobSummaryRow? row, DateTimeOffset now)
    {
        var running = state.Jobs.Runs.TryGetValue(parsed.Name, out var run) ? run : null;
        var moved = row is { MovedAt: not null } ? row : null;
        var basis = new JobStatusRow(parsed.Name, "scheduled", JobLauncher.LogFile(state.Jobs.LogDir, parsed.Name))
        {
            Scheduled = true,
            Pid = running?.Pid,
            StartedAt = running is null ? null : JobSchedule.Iso(running.StartedAt),
            LastExit = moved?.LastExitCode is { } code ? $"exit {code}" : null,
            LastRunAt = moved?.LastRunAt,
        };
        return parsed switch
        {
            RejectedJob rejected => basis with { State = "invalid", Error = rejected.Error },
            AParsedJob { Entry: var entry } => basis with
            {
                State = running is not null ? "running" : entry.Enabled ? "scheduled" : "disabled",
                Error = moved?.LastError,
                NextRunAt = entry.Enabled ? moved?.NextRunAt ?? JobSchedule.Iso(JobSchedule.FirstRun(entry, now, state.Jobs.Zone)) : null,
            },
            _ => basis,
        };
    }

    public static DaemonResponse Answer(JobStatusRow row) => DaemonResponse.Json(Write(writer => Row(writer, row)));

    public static DaemonResponse List(string instanceId, IReadOnlyList<JobStatusRow> rows) =>
        DaemonResponse.Json(
            Write(writer =>
            {
                writer.WriteStartObject();
                writer.WriteString("instanceId", instanceId);
                writer.WriteStartArray("jobs");
                foreach (var row in rows)
                    Row(writer, row);
                writer.WriteEndArray();
                writer.WriteEndObject();
            })
        );

    private static ReadOnlyMemory<byte> Write(Action<Utf8JsonWriter> body)
    {
        var buffer = new ArrayBufferWriter<byte>();
        using (var writer = new Utf8JsonWriter(buffer))
            body(writer);
        return buffer.WrittenMemory;
    }

    private static void Row(Utf8JsonWriter writer, JobStatusRow row)
    {
        writer.WriteStartObject();
        writer.WriteString("label", row.Label);
        writer.WriteString("state", row.State);
        if (row.Pid is { } pid)
            writer.WriteNumber("pid", pid);
        else
            writer.WriteNull("pid");
        writer.WriteNumber("restarts", row.Restarts);
        Nullable(writer, "startedAt", row.StartedAt);
        Nullable(writer, "lastExit", row.LastExit);
        writer.WriteString("logFile", row.LogFile);
        Nullable(writer, "error", row.Error);
        if (row.Scheduled)
        {
            Nullable(writer, "nextRunAt", row.NextRunAt);
            Nullable(writer, "lastRunAt", row.LastRunAt);
        }
        writer.WriteEndObject();
    }

    private static void Nullable(Utf8JsonWriter writer, string name, string? value)
    {
        if (value is null)
            writer.WriteNull(name);
        else
            writer.WriteString(name, value);
    }
}
