using System.Text.Json.Serialization;

namespace Dg.Phone.Nostr;

[JsonSerializable(typeof(NostrEvent))]
internal sealed partial class NostrJsonContext : JsonSerializerContext;
