using System.Text;
using System.Text.Json;
using Dg.Core.Daemon;
using Dg.Core.Json;

namespace Dg.Core.Tests.Daemon;

public sealed class DaemonHandleTests
{
    private const string File = "handle/pid-file.json";

    public static TheoryData<string> RowNames() => DaemonFixtures.RowNames(File);

    [Theory]
    [MemberData(nameof(RowNames))]
    public void Validate_FixtureRow_GivesTheBunVerdict(string name)
    {
        var row = DaemonFixtures.Row(File, name);
        var parsed = JsJson.TryParse(Encoding.UTF8.GetBytes(row.GetProperty("input").GetString()!), out var value);

        var handle = parsed ? DaemonHandle.Validate(value!) : null;

        Assert.Equal(row.GetProperty("accepted").GetBoolean(), handle is not null);
    }

    public static TheoryData<string> AcceptedRowNames() =>
        DaemonFixtures.RowNames(File, where: row => row.Flag("accepted"));

    [Theory]
    [MemberData(nameof(AcceptedRowNames))]
    public void Validate_AcceptedRow_KeepsTheFixtureFields(string name)
    {
        var row = DaemonFixtures.Row(File, name);
        var expected = row.GetProperty("handle");
        JsJson.TryParse(Encoding.UTF8.GetBytes(row.GetProperty("input").GetString()!), out var value);

        var handle = DaemonHandle.Validate(value!)!;

        Assert.Equal(expected.GetProperty("pid").GetDouble(), handle.Pid);
        Assert.Equal(expected.GetProperty("port").GetDouble(), handle.Port);
        Assert.Equal(expected.GetProperty("instanceId").GetString(), handle.InstanceId);
        Assert.Equal(expected.GetProperty("package").GetString(), handle.Versions.Package);
        Assert.Equal(expected.GetProperty("protocol").GetDouble(), handle.Versions.Protocol);
    }

    [Fact]
    public void ToString_HoldsNoSessionToken()
    {
        var handle = new DaemonHandle(1, 2, "instance", new DaemonVersions("1.0.0", 1));

        Assert.DoesNotContain("token", handle.ToString(), StringComparison.OrdinalIgnoreCase);
    }
}
