using System.Text.Json.Serialization;

namespace Dg.Daemon.Wire;

[JsonSerializable(typeof(Dictionary<string, PwExtVerbModuleData>))]
internal sealed partial class WireJsonContext;
