using System.Text.Json.Serialization;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Http;

[JsonSourceGenerationOptions(
    PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase,
    DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    Converters = [typeof(SecretJsonConverter), typeof(JsStringJsonConverter)]
)]
[JsonSerializable(typeof(StartRequest))]
[JsonSerializable(typeof(ChatCodeRequest))]
[JsonSerializable(typeof(ChatExchangeRequest))]
[JsonSerializable(typeof(StartedReply))]
[JsonSerializable(typeof(AttachedReply))]
[JsonSerializable(typeof(ExchangedReply))]
[JsonSerializable(typeof(CodeReply))]
[JsonSerializable(typeof(ClosedReply))]
[JsonSerializable(typeof(LocalSessionsReply))]
internal sealed partial class HttpJsonContext : JsonSerializerContext;
