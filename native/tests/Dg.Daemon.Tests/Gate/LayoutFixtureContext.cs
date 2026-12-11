using System.Text.Json.Serialization;

namespace Dg.Daemon.Tests.Gate;

[JsonSourceGenerationOptions(PropertyNameCaseInsensitive = true)]
[JsonSerializable(typeof(LegacyLayoutProbeTests.Fixture))]
internal sealed partial class LayoutFixtureContext : JsonSerializerContext;
