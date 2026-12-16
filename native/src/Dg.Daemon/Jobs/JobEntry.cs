using System.Collections.Immutable;

namespace Dg.Daemon.Jobs;

public sealed record JobEntry
{
    public required string Name { get; init; }

    public required string Mode { get; init; }

    public string? Schedule { get; init; }

    public string? Every { get; init; }

    public required ImmutableArray<string> Argv { get; init; }

    public required string Cwd { get; init; }

    public bool Enabled { get; init; }

    public bool Feed { get; init; }

    public string? Notify { get; init; }

    public double? TimeoutMs { get; init; }

    public required ImmutableArray<string> Credentials { get; init; }

    public string? EnvFile { get; init; }

    public required ImmutableArray<string> PassEnv { get; init; }

    public required long StopTimeoutMs { get; init; }

    public string? Grant { get; init; }

    public required ImmutableArray<KeyValuePair<string, string>> CredentialEnv { get; init; }
}

public abstract record ParsedJob(string Name);

public abstract record AParsedJob(JobEntry Entry) : ParsedJob(Entry.Name);

public sealed record ContinuousJob(JobEntry Entry) : AParsedJob(Entry);

public sealed record ScheduledJob(JobEntry Entry) : AParsedJob(Entry);

public sealed record RejectedJob(string Name, string Error) : ParsedJob(Name);
