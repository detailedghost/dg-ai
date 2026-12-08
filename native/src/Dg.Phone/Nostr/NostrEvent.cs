using System.Text.Json.Serialization;

namespace Dg.Phone.Nostr;

[JsonConverter(typeof(NostrEventConverter))]
public sealed record NostrEvent
{
    public string? Id { get; init; }
    public required string Pubkey { get; init; }
    public required long CreatedAt { get; init; }
    public required int Kind { get; init; }
    public required IReadOnlyList<IReadOnlyList<string>> Tags { get; init; }
    public required string Content { get; init; }
    public string? Sig { get; init; }
}
