using System.Collections.Immutable;
using Dg.Core.Daemon;
using Dg.Core.Json;
using Dg.Daemon.Errors;

namespace Dg.Daemon.Store;

/// <summary>A scheduled_jobs row as the job verbs read it, with the argv decrypted or the reason it does not decrypt.</summary>
public sealed record StoredJob(string Id, string Label, string Cwd, bool Enabled, string NextRunAt)
{
    public double? IntervalMs { get; init; }

    public string? CronExpr { get; init; }

    public string? LastRunAt { get; init; }

    public string? MovedAt { get; init; }

    public string? RenamedFrom { get; init; }

    public string? NotifyIdentity { get; init; }

    public ImmutableArray<string> Argv { get; init; } = [];

    public string? ArgvError { get; init; }
}

public sealed partial class StoreInterpreter
{
    public StoredJob? JobByLabel(string label)
    {
        ArgumentNullException.ThrowIfNull(label);
        return Db.CliJobByLabel(label) is { } row ? Hydrate(row) : null;
    }

    public ImmutableArray<StoredJob> UnmovedJobs()
    {
        var rows = Db.UnmovedJobRows();
        var jobs = ImmutableArray.CreateBuilder<StoredJob>(rows.Count);
        foreach (var row in rows)
            jobs.Add(Hydrate(row));
        return jobs.MoveToImmutable();
    }

    public bool DeleteJob(string id)
    {
        ArgumentNullException.ThrowIfNull(id);
        return Db.DeleteJob(id);
    }

    private StoredJob Hydrate(CliJobRow row)
    {
        var job = new StoredJob(row.Id, row.Label, row.Cwd, row.Enabled, row.NextRunAt)
        {
            IntervalMs = row.IntervalMs,
            CronExpr = row.CronExpr,
            LastRunAt = row.LastRunAt,
            MovedAt = row.MovedAt,
            RenamedFrom = row.RenamedFrom,
            NotifyIdentity = row.NotifyIdentity,
        };
        try
        {
            var text = _box.DecryptText(row.Argv.Ciphertext, row.Argv.Nonce, row.Argv.Tag, SchedulerAad(JobArgvDomain, row.Id));
            return job with { Argv = ArgvOf(text) };
        }
        catch (Exception failure) when (failure is not OutOfMemoryException)
        {
            return job with { ArgvError = ErrorText.Describe(failure) };
        }
    }

    private static ImmutableArray<string> ArgvOf(string text)
    {
        if (!JsJson.TryParse(System.Text.Encoding.UTF8.GetBytes(text), out var parsed) || parsed!.Kind != JsKind.Array)
            throw new DaemonCliException("the job argv is not a JSON array");
        var items = ImmutableArray.CreateBuilder<string>(parsed.Items.Count);
        foreach (var item in parsed.Items)
            items.Add(item.Kind == JsKind.String ? item.AsString() : "");
        return items.MoveToImmutable();
    }
}
