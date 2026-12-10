using System.Text.Json;
using Dg.Phone.Discovery;

namespace Dg.Phone.Tests.Discovery;

public sealed class SessionNamesFixtureTests
{
    private static JsonElement Section(string name)
    {
        using var document = PhoneFixtures.Load("names/rules.json");
        return document.RootElement.GetProperty(name).Clone();
    }

    private static string? Optional(JsonElement row, string property) =>
        row.TryGetProperty(property, out var text) && text.ValueKind == JsonValueKind.String
            ? text.GetString()
            : null;

    [Fact]
    public void SlugHandle_EveryInput_SlugsLikeTheBun()
    {
        foreach (var row in Section("slug").EnumerateArray())
            Assert.Equal(Optional(row, "handle"), SessionNames.SlugHandle(Optional(row, "input")));
    }

    [Fact]
    public void SlugDropsText_EveryName_DecidesLikeTheBun()
    {
        foreach (var row in Section("slugDrops").EnumerateArray())
        {
            var name = row.Text("name");
            Assert.Equal(Optional(row, "handle"), SessionNames.SlugHandle(name));
            if (Optional(row, "handle") is { } handle)
                Assert.Equal(row.GetProperty("drops").GetBoolean(), SessionNames.SlugDropsText(name, handle));
        }
    }

    [Fact]
    public void FallbackHandle_EveryCase_PicksTheSameHandle()
    {
        foreach (var row in Section("fallback").EnumerateArray())
        {
            HashSet<string> used = new(StringComparer.Ordinal);
            foreach (var item in row.GetProperty("used").EnumerateArray())
                used.Add(item.GetString()!);

            Assert.Equal(
                Optional(row, "handle"),
                SessionNames.FallbackHandle(row.Text("runtime"), Optional(row, "id"), used)
            );
        }
    }

    [Fact]
    public void Choose_EveryInput_ChoosesTheSameName()
    {
        foreach (var row in Section("choose").EnumerateArray())
        {
            var input = row.GetProperty("input");
            List<string?> titles = [];
            if (input.TryGetProperty("titles", out var list))
            {
                foreach (var title in list.EnumerateArray())
                    titles.Add(title.ValueKind == JsonValueKind.String ? title.GetString() : null);
            }

            var name = SessionNames.Choose(
                new SessionNameInput(
                    input.Text("runtime"),
                    input.TryGetProperty("id", out var id) ? id.GetString() : null,
                    titles,
                    input.TryGetProperty("label", out var label) ? label.GetString() : null,
                    input.TryGetProperty("prompt", out var prompt) ? prompt.GetString() : null,
                    input.TryGetProperty("bareWordIsPrompt", out var bare) && bare.GetBoolean()
                )
            );

            Assert.Equal(Optional(row, "name"), name);
        }
    }

    [Fact]
    public void ActivitySeconds_EveryValue_ReadsLikeTheBun()
    {
        foreach (var row in Section("activity").EnumerateArray())
        {
            var expected = row.GetProperty("seconds") is { ValueKind: JsonValueKind.Number } n
                ? n.GetInt64()
                : (long?)null;

            Assert.Equal(expected, SessionNames.ActivitySeconds(row.GetProperty("value"), TimeZoneInfo.Utc));
        }
    }

    [Fact]
    public void ActivitySeconds_TimeWithoutAnOffset_ReadsAsLocalTimeLikeTheBun()
    {
        var plusTwo = TimeZoneInfo.CreateCustomTimeZone("plus-two", TimeSpan.FromHours(2), "plus-two", "plus-two");
        using var utc = JsonDocument.Parse("\"2026-01-01T00:00:00\"");

        Assert.Equal(1_767_218_400L, SessionNames.ActivitySeconds(utc.RootElement, plusTwo));
        Assert.Equal(1_767_225_600L, SessionNames.ActivitySeconds(utc.RootElement, TimeZoneInfo.Utc));
    }

    [Fact]
    public void ActivitySeconds_HugeNumber_ClampsInsteadOfOverflowing()
    {
        using var huge = JsonDocument.Parse("1e300");

        Assert.Equal((long)9.2e18, SessionNames.ActivitySeconds(huge.RootElement, TimeZoneInfo.Utc));
    }

    [Fact]
    public void TailLines_EveryCase_KeepsTheNewestNonEmptyLines()
    {
        foreach (var row in Section("tail").EnumerateArray())
        {
            Assert.Equal(
                row.GetProperty("lines").EnumerateArray().Select(line => line.GetString()!).ToList(),
                SessionNames.TailLines(row.Text("text"), row.GetProperty("max").GetInt32())
            );
        }
    }

    [Fact]
    public void Collate_AsciiOrder_MatchesTheBunCollator()
    {
        var order = Section("asciiOrder").GetString()!;
        for (var i = 0; i < order.Length; i++)
        {
            for (var j = 0; j < order.Length; j++)
            {
                var expected = Math.Sign(i.CompareTo(j));
                Assert.Equal(expected, Math.Sign(SessionNames.Collate(order[i].ToString(), order[j].ToString())));
            }
        }
    }

    [Fact]
    public void Collate_EveryPair_MatchesTheBunCollator()
    {
        foreach (var row in Section("collation").EnumerateArray())
        {
            Assert.Equal(
                row.GetProperty("sign").GetInt32(),
                Math.Sign(SessionNames.Collate(row.Text("left"), row.Text("right")))
            );
        }
    }
}
