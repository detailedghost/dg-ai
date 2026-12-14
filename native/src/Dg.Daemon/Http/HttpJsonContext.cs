using System.Text.Json.Serialization;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Http;

[JsonSourceGenerationOptions(
    PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase,
    DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    Converters = [typeof(SecretJsonConverter), typeof(JsStringJsonConverter), typeof(JsValueJsonConverter)]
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
[JsonSerializable(typeof(ServiceApiOk<CredentialSummaryBody[]>))]
[JsonSerializable(typeof(ServiceApiOk<CredentialRecordBody>))]
[JsonSerializable(typeof(ServiceApiError))]
[JsonSerializable(typeof(SecretNameBody))]
internal sealed partial class HttpJsonContext : JsonSerializerContext;
