using Dg.Phone.Listener;
using Dg.Phone.Nostr;

namespace Dg.Phone.Tests.Listener;

public sealed class ListenerKeysTests
{
    private static readonly IReadOnlySet<string> None = new HashSet<string>();

    private static KeyEntry Key(string id, string pub = "aa") => new(id, pub, [1]);

    private static IReadOnlySet<string> Unreadable(params string[] ids) =>
        new HashSet<string>(ids, StringComparer.Ordinal);

    [Fact]
    public void Notice_AddedKeyWasUnreadableBefore_SaysItBecameReadable()
    {
        var notice = ListenerKeys.Notice([Key("default")], [Key("default"), Key("extra")], Unreadable("extra"));

        Assert.Equal("a key became readable", notice);
    }

    [Fact]
    public void Notice_EveryAddedKeyWasUnreadable_SaysItBecameReadable()
    {
        var notice = ListenerKeys.Notice(
            [Key("default")],
            [Key("default"), Key("a"), Key("b")],
            Unreadable("a", "b")
        );

        Assert.Equal("a key became readable", notice);
    }

    [Fact]
    public void Notice_AddedKeyWasNotUnreadableBefore_SaysKeyChanged()
    {
        var notice = ListenerKeys.Notice([Key("default")], [Key("default"), Key("extra")], None);

        Assert.Equal("key changed", notice);
    }

    [Fact]
    public void Notice_OneAddedKeyWasUnreadableAndAnotherWasNot_SaysKeyChanged()
    {
        var notice = ListenerKeys.Notice(
            [Key("default")],
            [Key("default"), Key("a"), Key("b")],
            Unreadable("a")
        );

        Assert.Equal("key changed", notice);
    }

    [Fact]
    public void Notice_KeyRemovedAndAnotherBecameReadable_SaysKeyChanged()
    {
        var notice = ListenerKeys.Notice([Key("old"), Key("default")], [Key("default"), Key("extra")], Unreadable("extra"));

        Assert.Equal("key changed", notice);
    }

    [Fact]
    public void Notice_KeyPubChangedAndAnotherBecameReadable_SaysKeyChanged()
    {
        var notice = ListenerKeys.Notice(
            [Key("default", "aa")],
            [Key("default", "bb"), Key("extra")],
            Unreadable("extra")
        );

        Assert.Equal("key changed", notice);
    }

    [Fact]
    public void Notice_NothingAdded_SaysKeyChanged()
    {
        Assert.Equal("key changed", ListenerKeys.Notice([Key("default", "aa")], [Key("default", "bb")], None));
        Assert.Equal("key changed", ListenerKeys.Notice([Key("default")], [], None));
        Assert.Equal("key changed", ListenerKeys.Notice([Key("default")], [Key("default")], Unreadable("default")));
    }
}
