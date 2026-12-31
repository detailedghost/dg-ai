using System.Text.Json.Serialization;

namespace Dg.Daemon.Wire;

[JsonSerializable(typeof(AckFrame))]
[JsonSerializable(typeof(AgentMessageFrame))]
[JsonSerializable(typeof(ProgressFrame))]
[JsonSerializable(typeof(CommandResultFrame))]
[JsonSerializable(typeof(ManifestPublishFrame))]
[JsonSerializable(typeof(SessionListFrame))]
[JsonSerializable(typeof(SessionPendingFrame))]
[JsonSerializable(typeof(SessionClosedFrame))]
[JsonSerializable(typeof(SessionDisconnectedFrame))]
[JsonSerializable(typeof(HistoryResponseFrame))]
[JsonSerializable(typeof(ErrorFrame))]
[JsonSerializable(typeof(ConfigResultFrame))]
[JsonSerializable(typeof(OverwatchStateFrame))]
[JsonSerializable(typeof(OverwatchOpenFrame))]
[JsonSerializable(typeof(PwExtCredentialStoredFrame))]
[JsonSerializable(typeof(PwExtCredentialValueFrame))]
[JsonSerializable(typeof(PhiSitesFrame))]
internal sealed partial class WireJsonContext;
