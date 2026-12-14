using Dg.Core.Redact;

namespace Dg.Core.Tests.Redact;

public sealed class CredentialScrubberTests
{
    private const string Value = "hunter2-secret";

    [Fact]
    public void SecretForms_PlainValue_ListsEveryEncodingLongestFirstWithoutDuplicates()
    {
        var forms = CredentialScrub.SecretForms(["p@ss w/rd+1"]);

        Assert.Equal(
            [
                "p%40ss%20w%2Frd%2B1",
                "p%40ss%20w%2frd%2b1",
                "p%40ss+w%2Frd%2B1",
                "p%40ss+w%2frd%2b1",
                "cEBzcyB3L3JkKzE=",
                "cEBzcyB3L3JkKzE",
                "p@ss w/rd+1",
            ],
            forms
        );
    }

    [Fact]
    public void SecretForms_ShortValue_KeepsOnlyFormsOfAtLeastFourCharacters()
    {
        var forms = CredentialScrub.SecretForms(["ab", "abcd"]);

        Assert.Equal(["YWJjZA==", "YWJjZA", "YWI=", "abcd"], forms);
    }

    [Fact]
    public void SecretForms_ValueWithQuoteAndNewline_ListsTheJsonEscapedForm()
    {
        var forms = CredentialScrub.SecretForms(["é\"\n"]);

        Assert.Equal(["%C3%A9%22%0A", "%c3%a9%22%0a", "w6kiCg==", "w6kiCg", "é\\\"\\n"], forms);
    }

    [Fact]
    public void ScrubText_ValueInPlainAndBase64Form_MasksOnlyTheValueForms()
    {
        var text = CredentialScrub.ScrubText("x p@ss w/rd+1 y cA==", ["p@ss w/rd+1"]);

        Assert.Equal("x [redacted] y cA==", text);
    }

    [Fact]
    public void ScrubText_OverlappingForms_ShareOneMarker()
    {
        var overlapping = CredentialScrub.ScrubText("abcdef", ["abcd", "cdef"]);
        var adjacent = CredentialScrub.ScrubText("abcdabcd", ["abcd"]);

        Assert.Equal("[redacted]", overlapping);
        Assert.Equal("[redacted][redacted]", adjacent);
    }

    [Fact]
    public void Push_ValueSplitAcrossTwoChunks_MasksItAndHoldsOnlyThePossiblePrefix()
    {
        var scrubber = new StreamScrubber([Value]);

        var first = scrubber.Push("out hunter2");
        var second = scrubber.Push("-secret done");
        var rest = scrubber.Flush();

        Assert.Equal("out ", first);
        Assert.Equal("[redacted] done", second);
        Assert.Equal("", rest);
    }

    [Fact]
    public void Push_PromptThatCouldStartAValue_ShowsUpAtFlush()
    {
        var scrubber = new StreamScrubber([Value]);

        var shown = scrubber.Push("prompt> hunt");
        var rest = scrubber.Flush();

        Assert.Equal("prompt> ", shown);
        Assert.Equal("hunt", rest);
    }

    [Fact]
    public void Push_NoValues_PassesEveryChunkThrough()
    {
        var scrubber = new StreamScrubber([]);

        Assert.Equal("anything", scrubber.Push("anything"));
        Assert.Equal("", scrubber.Flush());
    }

    [Fact]
    public void Flush_AfterFlush_StartsAClearStream()
    {
        var scrubber = new StreamScrubber([Value]);
        scrubber.Push("hunter2");
        scrubber.Flush();

        var again = scrubber.Push("hunter2-secret") + scrubber.Flush();

        Assert.Equal("[redacted]", again);
    }

    [Theory]
    [InlineData("before hunter2-secret after")]
    [InlineData("hunter2-secret")]
    [InlineData("a hunter2-secrethunter2-secret b")]
    [InlineData("quoted hunter2-secret\\n and aHVudGVyMi1zZWNyZXQ= and aHVudGVyMi1zZWNyZXQ tail")]
    public void Push_EverySplitOfTheText_GivesTheWholeTextResultAndNeverTheValue(string text)
    {
        var expected = CredentialScrub.ScrubText(text, [Value]);

        for (var cut = 0; cut <= text.Length; cut++)
        {
            var scrubber = new StreamScrubber([Value]);
            var output = scrubber.Push(text[..cut]) + scrubber.Push(text[cut..]) + scrubber.Flush();

            Assert.Equal(expected, output);
            Assert.DoesNotContain(Value, output, StringComparison.Ordinal);
        }
    }

    [Fact]
    public void Push_OneCharacterAtATime_NeverLeaksTheValue()
    {
        const string text = "line one hunter2-secret line two";
        var scrubber = new StreamScrubber([Value]);
        var output = string.Concat(text.Select(c => scrubber.Push(c.ToString()))) + scrubber.Flush();

        Assert.Equal(CredentialScrub.ScrubText(text, [Value]), output);
    }
}
