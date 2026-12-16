using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Dg.Core.Json;
using Microsoft.Data.Sqlite;

namespace Dg.Daemon.Tests.Credentials;

public sealed partial class CredentialsFrameFixtureReplayTests
{
    private static readonly JsValue Fixture = FixtureJson.Load("credentials", "frames.json");

    public static TheoryData<string> Scenarios => new(Fixture.List("scenarios").Select(scenario => scenario.Text("name")));

    [Fact]
    public void Fixture_CoversEveryOperationAndEveryAccessRule()
    {
        var operations = Fixture.List("scenarios").SelectMany(scenario => scenario.List("steps")).Select(step => step.At("request").Text("operation")).ToHashSet(StringComparer.Ordinal);
        var sockets = Fixture.List("scenarios").SelectMany(scenario => scenario.List("steps")).Select(step => step.TextOrNull("socket") ?? "session").ToHashSet(StringComparer.Ordinal);

        Assert.Superset(
            new HashSet<string>(["set", "get", "list", "delete", "grant", "revoke", "grant-list", "intake", "approval-sign", "approval-verify", "exec"], StringComparer.Ordinal),
            operations
        );
        Assert.Superset(new HashSet<string>(["session", "extension", "localPage", "none"], StringComparer.Ordinal), sockets);
        Assert.Contains(sockets, name => name.StartsWith("grant:", StringComparison.Ordinal));
    }

    [Theory]
    [MemberData(nameof(Scenarios))]
    public void Replay_Scenario_GivesTheBunResultOrTheBunErrorText(string name)
    {
        var scenario = Fixture.List("scenarios").Single(candidate => candidate.Text("name") == name);
        using var rig = new CredentialsCliRig();
        var grants = new Dictionary<string, (long Socket, string Token)>(StringComparer.Ordinal);
        var extension = (long?)null;
        var page = (long?)null;
        var none = (long?)null;
        var index = 0;

        foreach (var step in scenario.List("steps"))
        {
            index++;
            var request = (JsonObject)JsonNode.Parse(System.Text.Encoding.UTF8.GetString(JsJson.Stringify(step.At("request"))))!;
            var kind = step.TextOrNull("socket") ?? "session";
            JsonElement answer;
            if (kind == "session")
                answer = rig.Call(request["operation"]!.GetValue<string>(), Without(request, "operation"));
            else if (kind == "extension")
                answer = rig.Call(request["operation"]!.GetValue<string>(), Without(request, "operation"), extension ??= rig.Sockets.OpenExtension(rig.Session));
            else if (kind == "localPage")
                answer = rig.Call(request["operation"]!.GetValue<string>(), Without(request, "operation"), page ??= rig.Sockets.OpenPage(rig.Session));
            else if (kind == "none")
                answer = rig.Call(request["operation"]!.GetValue<string>(), Without(request, "operation"), none ??= rig.Sockets.OpenCli(null));
            else
            {
                var prefix = kind["grant:".Length..];
                if (!grants.TryGetValue(prefix, out var grant))
                    grants[prefix] = grant = rig.OpenGrantSocket(prefix);
                var fields = Without(request, "operation");
                fields["grant"] = rig.GrantAuth(prefix, grant.Token);
                answer = rig.Call(request["operation"]!.GetValue<string>(), fields, grant.Socket);
            }

            var expected = step.At("expect");
            Assert.True(expected.Flag("ok") == answer.GetProperty("ok").GetBoolean(), $"{name} step {index}: {answer.GetRawText()}");
            if (expected.TextOrNull("error") is { } error)
                Assert.Equal(error, answer.GetProperty("error").GetString());
            if (expected.Has("value"))
                AssertShape(expected.At("value"), answer.GetProperty("value"), $"{name} step {index} value");
        }
        SqliteConnection.ClearAllPools();
    }

    private static JsonObject Without(JsonObject source, string key)
    {
        var copy = (JsonObject)source.DeepClone();
        copy.Remove(key);
        return copy;
    }

    private static string WindowsNormalized(string path) =>
        OperatingSystem.IsWindows() ? path.Replace('\\', '/').ToLowerInvariant() : path;

    private static void AssertShape(JsValue expected, JsonElement actual, string path)
    {
        switch (expected.Kind)
        {
            case JsKind.String when expected.AsString() == "@@time@@":
                Assert.True(actual.ValueKind == JsonValueKind.String && IsoPattern().IsMatch(actual.GetString()!), $"{path}: {actual.GetRawText()}");
                break;
            case JsKind.String when expected.AsString() == "@@token@@":
                Assert.True(actual.ValueKind == JsonValueKind.String && actual.GetString()!.Length > 0, path);
                break;
            case JsKind.String when expected.AsString() == "@@path@@":
                Assert.Matches(OperatingSystem.IsWindows() ? @"^[a-z]:/.+/[a-z0-9][a-z0-9._-]*\.token$" : @"^/.+/[a-z0-9][a-z0-9._-]*\.token$", WindowsNormalized(actual.GetString()!));
                break;
            case JsKind.String when expected.AsString() == "@@mac@@":
                Assert.Matches(@"^[0-9a-f]{64}$", actual.GetString()!);
                break;
            case JsKind.String when expected.AsString() == "@@url@@":
                Assert.Matches(@"^http://127\.0\.0\.1:\d+/secret#code=[A-Za-z0-9_-]{32,}$", actual.GetString()!);
                break;
            case JsKind.String:
                Assert.Equal(expected.AsString(), actual.GetString());
                break;
            case JsKind.Array:
                Assert.Equal(expected.Items.Count, actual.GetArrayLength());
                for (var i = 0; i < expected.Items.Count; i++)
                    AssertShape(expected.Items[i], actual[i], $"{path}[{i}]");
                break;
            case JsKind.Object:
                Assert.Equal(JsonValueKind.Object, actual.ValueKind);
                foreach (var (name, member) in expected.Properties)
                    AssertShape(member, actual.GetProperty(name), $"{path}.{name}");
                Assert.Equal(expected.Properties.Select(property => property.Key).Order(StringComparer.Ordinal), actual.EnumerateObject().Select(property => property.Name).Order(StringComparer.Ordinal));
                break;
            case JsKind.Null:
                Assert.Equal(JsonValueKind.Null, actual.ValueKind);
                break;
            case JsKind.Boolean:
                Assert.Equal(expected.AsBoolean(), actual.GetBoolean());
                break;
            default:
                Assert.Equal(expected.AsNumber(), actual.GetDouble());
                break;
        }
    }

    [GeneratedRegex(@"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$")]
    private static partial Regex IsoPattern();
}
