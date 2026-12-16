using System.Text.Json.Serialization;

namespace Dg.Daemon.Wire;

[JsonSourceGenerationOptions(
    PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase,
    DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    Converters = [typeof(SecretJsonConverter), typeof(JsValueJsonConverter)]
)]
internal sealed partial class WireJsonContext : JsonSerializerContext;
