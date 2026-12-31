using Dg.Daemon.Jobs;

namespace Dg.Daemon.Tests.Jobs;

public sealed class JobNotifyTests
{
    [Fact]
    public void Body_FewTitles_ListsEachOne()
    {
        Assert.Equal(
            "scheduled job \"nightly\" reported 2 new item(s):\n- first\n- second",
            JobNotify.Body("nightly", ["first", "second"])
        );
    }

    [Fact]
    public void Body_MoreThanFiveTitles_ShowsFiveAndCountsTheRest()
    {
        var body = JobNotify.Body("nightly", ["t1", "t2", "t3", "t4", "t5", "t6", "t7"]);

        Assert.Equal(
            "scheduled job \"nightly\" reported 7 new item(s):\n- t1\n- t2\n- t3\n- t4\n- t5\n- ...and 2 more",
            body
        );
    }

    [Fact]
    public void Body_TitleWithControlAndBidiCharacters_IsSanitizedAndClipped()
    {
        var body = JobNotify.Body("nightly", ["ok\n- forged line\u202e" + new string('x', 300)]);

        var lines = body.Split('\n');
        Assert.Equal(2, lines.Length);
        Assert.StartsWith("- ok\\u{a}- forged line\\u{202e}x", lines[1], StringComparison.Ordinal);
        Assert.Equal("- ".Length + 200 + "\\u{a}\\u{202e}".Length - 2, lines[1].Length);
    }
}
