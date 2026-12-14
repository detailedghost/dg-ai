using System.Text.Json.Serialization;

namespace Dg.Daemon.Wire;

[JsonSerializable(typeof(CredentialsErrorFrame))]
[JsonSerializable(typeof(CredentialsExecOutputFrame))]
[JsonSerializable(typeof(CredentialsResultFrame<CredentialRecordBody>))]
[JsonSerializable(typeof(CredentialsResultFrame<CredentialSummaryBody[]>))]
[JsonSerializable(typeof(CredentialsResultFrame<GrantSummaryBody[]>))]
[JsonSerializable(typeof(CredentialsResultFrame<GrantPathBody>))]
[JsonSerializable(typeof(CredentialsResultFrame<IntakeBody>))]
[JsonSerializable(typeof(CredentialsResultFrame<ExecExitBody>))]
[JsonSerializable(typeof(CredentialsResultFrame<bool>))]
[JsonSerializable(typeof(CredentialsResultFrame<string>))]
internal sealed partial class WireJsonContext;
