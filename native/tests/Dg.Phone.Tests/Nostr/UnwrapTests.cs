using Dg.Phone.Nostr;

namespace Dg.Phone.Tests.Nostr;

public sealed class UnwrapTests
{
    public static TheoryData<string> ValidNames =>
        PhoneFixtures.RowNames(WrapFixtures.UnwrapFile, "valid");

    public static TheoryData<string> RejectNames =>
        PhoneFixtures.RowNames(WrapFixtures.UnwrapFile, "reject");

    [Theory]
    [MemberData(nameof(ValidNames))]
    public void Unwrap_ValidGoldenWrap_ReturnsTheRumorNostrToolsProduced(string name)
    {
        var row = PhoneFixtures.Row(WrapFixtures.UnwrapFile, "valid", name);
        var wrap = WrapFixtures.Event(row.GetProperty("wrap"));

        var result = Nip59.Unwrap(wrap, WrapFixtures.Keys());

        Assert.Equal(UnwrapRejection.None, result.Rejection);
        Assert.Equal(row.Text("keyId"), result.Key?.Id);
        WrapFixtures.AssertRumor(row.GetProperty("rumor"), result.Rumor);
    }

    [Theory]
    [MemberData(nameof(RejectNames))]
    public void Unwrap_InvalidGoldenWrap_RejectsWithTheNamedCause(string name)
    {
        var row = PhoneFixtures.Row(WrapFixtures.UnwrapFile, "reject", name);
        var wrap = WrapFixtures.Event(row.GetProperty("wrap"));

        var result = Nip59.Unwrap(wrap, WrapFixtures.Keys());

        Assert.Equal(row.Text("cause"), result.Rejection.ToName());
        Assert.Null(result.Rumor);
        Assert.Null(result.Key);
    }

    [Fact]
    public void Unwrap_RejectFixtures_CoverEveryRejection()
    {
        using var document = PhoneFixtures.Load(WrapFixtures.UnwrapFile);
        var named = document
            .RootElement.GetProperty("reject")
            .EnumerateArray()
            .Select(row => row.Text("cause"))
            .ToHashSet();

        var all = Enum.GetValues<UnwrapRejection>()
            .Where(rejection => rejection != UnwrapRejection.None)
            .Select(rejection => rejection.ToName())
            .ToHashSet();

        Assert.Equal(all.Order(), named.Order());
    }

    [Fact]
    public void PickKey_WrapAddressedToTheSecondKey_ReturnsThatKeyAndNothingElse()
    {
        var row = PhoneFixtures.Row(WrapFixtures.UnwrapFile, "valid", "chat-to-second-key");
        var wrap = WrapFixtures.Event(row.GetProperty("wrap"));
        var keys = WrapFixtures.Keys();

        Assert.Equal("work", Nip59.PickKey(wrap, keys)?.Id);
        Assert.Null(Nip59.PickKey(wrap, [keys[0]]));
        Assert.Null(Nip59.PickKey(wrap, []));
    }

    [Fact]
    public void Unwrap_NoHeldKeyMatchesTheTag_RejectsBeforeAnyDecrypt()
    {
        var row = PhoneFixtures.Row(WrapFixtures.UnwrapFile, "valid", "chat-direct");
        var wrap = WrapFixtures.Event(row.GetProperty("wrap"));
        var unusable = new KeyEntry("broken", new string('a', 64), [1, 2, 3]);

        var result = Nip59.Unwrap(wrap, [unusable]);

        Assert.Equal(UnwrapRejection.NoMatchingKey, result.Rejection);
    }

    [Fact]
    public void Unwrap_MatchingKeyWithAShortSecret_RejectsWithoutThrowing()
    {
        var row = PhoneFixtures.Row(WrapFixtures.UnwrapFile, "valid", "chat-direct");
        var wrap = WrapFixtures.Event(row.GetProperty("wrap"));
        var held = WrapFixtures.Keys()[0];

        var result = Nip59.Unwrap(wrap, [held with { Secret = [1, 2, 3] }]);

        Assert.Equal(UnwrapRejection.WrapDecrypt, result.Rejection);
    }

    [Fact]
    public void Unwrap_NullArguments_Throw()
    {
        var row = PhoneFixtures.Row(WrapFixtures.UnwrapFile, "valid", "chat-direct");
        var wrap = WrapFixtures.Event(row.GetProperty("wrap"));

        Assert.Throws<ArgumentNullException>(() => Nip59.Unwrap(null!, WrapFixtures.Keys()));
        Assert.Throws<ArgumentNullException>(() => Nip59.Unwrap(wrap, null!));
    }

    [Fact]
    public void ToName_EveryRejection_IsAUniqueKebabCaseName()
    {
        var names = Enum.GetValues<UnwrapRejection>()
            .Select(rejection => rejection.ToName())
            .ToArray();

        Assert.Equal(names.Length, names.Distinct().Count());
        Assert.All(names, name => Assert.Matches("^[a-z]+(-[a-z]+)*$", name));
    }
}
