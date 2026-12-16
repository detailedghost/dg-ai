using System.Text.Json.Serialization;

namespace Dg.Daemon.Wire;

[JsonSerializable(typeof(SessionAdoptFrame))]
internal sealed partial class WireJsonContext;
