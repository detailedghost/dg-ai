using Dg.Phone.Vault;

namespace Dg.Phone.Tests.Vault;

public sealed class KeyPeriodsTests
{
    private const string File = "vault/periods.json";

    public static TheoryData<string> Zones => PhoneFixtures.RowNames(File, "zones", "zone");

    [Theory]
    [MemberData(nameof(Zones))]
    public void Of_FixtureTimes_GiveTheBunWeekInEveryZone(string zoneName)
    {
        using var document = PhoneFixtures.Load(File);
        var zone = TimeZoneInfo.FindSystemTimeZoneById(zoneName);
        var times = document.RootElement.GetProperty("times").EnumerateArray().Select(static t => t.GetInt64()).ToArray();
        var expected = PhoneFixtures.Row(File, "zones", zoneName, "zone").GetProperty("periods");

        for (var i = 0; i < times.Length; i++)
        {
            var row = expected[i];
            Assert.Equal(row[0].GetString(), KeyPeriods.Of(times[i], 0, zone));
            Assert.Equal(row[1].GetString(), KeyPeriods.Of(times[i], 1, zone));
            Assert.Equal(row[2].GetString(), KeyPeriods.Of(times[i], -1, zone));
        }
    }

    [Theory]
    [MemberData(nameof(Zones))]
    public void EndOf_FixturePeriods_GiveTheBunLocalMonday(string zoneName)
    {
        var zone = TimeZoneInfo.FindSystemTimeZoneById(zoneName);
        var ends = PhoneFixtures.Row(File, "zones", zoneName, "zone").GetProperty("ends");

        foreach (var end in ends.EnumerateArray())
            Assert.Equal(end[1].GetInt64(), KeyPeriods.EndOf(end[0].GetString()!, zone));
    }

    [Theory]
    [MemberData(nameof(Zones))]
    public void LocalMinute_FixtureTimes_GiveTheBunReceivedNamePrefix(string zoneName)
    {
        using var document = PhoneFixtures.Load(File);
        var zone = TimeZoneInfo.FindSystemTimeZoneById(zoneName);
        var times = document.RootElement.GetProperty("times").EnumerateArray().Select(static t => t.GetInt64()).ToArray();
        var names = PhoneFixtures.Row(File, "zones", zoneName, "zone").GetProperty("names");

        for (var i = 0; i < times.Length; i++)
            Assert.Equal(names[i].GetString(), $"alice-{KeyPeriods.LocalMinute(times[i], zone)}-xxxx");
    }

    [Fact]
    public void EndOf_MalformedPeriod_IsNull()
    {
        using var document = PhoneFixtures.Load(File);

        foreach (var row in document.RootElement.GetProperty("malformedEnds").EnumerateArray())
            Assert.Null(KeyPeriods.EndOf(row.GetProperty("period").GetString()!));
    }

    [Fact]
    public void EndOf_YearZero_IsNullInsteadOfThrowing()
    {
        Assert.Null(KeyPeriods.EndOf("0000-w01"));
    }
}
