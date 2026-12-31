using System.Text.Json.Serialization;
using Dg.Daemon.Settings;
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
[JsonSerializable(typeof(JobCredentialsStatusBody))]
[JsonSerializable(typeof(JobCredentialsOkBody))]
[JsonSerializable(typeof(JobCredentialsDeletedBody))]
[JsonSerializable(typeof(JobGrantPathBody))]
[JsonSerializable(typeof(ServiceApiOk<RefreshedValueBody>))]
[JsonSerializable(typeof(RefreshErrorBody))]
[JsonSerializable(typeof(SettingsTokenBody))]
[JsonSerializable(typeof(SettingsDataBody))]
[JsonSerializable(typeof(SettingsErrorBody))]
internal sealed partial class HttpJsonContext : JsonSerializerContext;
