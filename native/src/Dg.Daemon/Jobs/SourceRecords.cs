using System.Collections.Immutable;
using Dg.Core.Json;

namespace Dg.Daemon.Jobs;

public sealed record SourcePaths(string JobsDir, string SourcesPath);

public sealed record SourcePin(string Kind, string Value)
{
    /// <summary>True when the file held "value" before "kind".</summary>
    public bool ValueFirst { get; init; }
}

public sealed record SourceMarks(bool? PrefixAccepted, ImmutableArray<string>? SetupDone)
{
    public static SourceMarks None { get; } = new(null, null);
}

public abstract record SourceRecord(SourceMarks Marks)
{
    /// <summary>The key order of the record as read, so a rewrite keeps the Bun bytes.</summary>
    public ImmutableArray<string> KeyOrder { get; init; } = [];
}

public sealed record GitSourceRecord(
    string Url,
    string? Ref,
    string Sha,
    ImmutableArray<string> Jobs,
    string DeclarationHash,
    JsValue Credentials,
    SourcePin? Pin,
    string? Tree,
    SourceMarks Marks
) : SourceRecord(Marks);

public sealed record PathSourceRecord(
    string Path,
    ImmutableArray<string> Jobs,
    string? DeclarationHash,
    JsValue Credentials,
    SourcePin? Pin,
    SourceMarks Marks
) : SourceRecord(Marks);

public sealed record CommandSourceRecord(SourceMarks Marks) : SourceRecord(Marks);

public sealed record SourceMatch(string Source, SourceRecord Record);
