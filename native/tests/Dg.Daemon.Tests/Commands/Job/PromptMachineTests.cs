using System.Text;
using Dg.Daemon.Commands.Job;
using Dg.Daemon.Errors;

namespace Dg.Daemon.Tests.Commands.Job;

public sealed class PromptMachineTests
{
    private sealed class FakeTerminal(params string[] chunks) : IRawTerminal
    {
        private readonly Queue<string> _chunks = new(chunks);

        public List<bool> Raw { get; } = [];

        public StringBuilder Written { get; } = new();

        public void SetRawMode(bool on) => Raw.Add(on);

        public void Write(string text) => Written.Append(text);

        public ValueTask<string?> ReadChunkAsync(CancellationToken ct) => ValueTask.FromResult(_chunks.TryDequeue(out var chunk) ? chunk : null);
    }

    private static async Task<string> HiddenAsync(params string[] chunks) =>
        await HiddenPrompt.ReadAsync(new FakeTerminal(chunks), "", TestContext.Current.CancellationToken);

    [Fact]
    public async Task ReadAsync_TypedText_GivesTheTextAndWritesOnlyThePromptAndANewline()
    {
        var terminal = new FakeTerminal("abc", "def\r");

        var value = await HiddenPrompt.ReadAsync(terminal, "Token: ", TestContext.Current.CancellationToken);

        Assert.Equal("abcdef", value);
        Assert.Equal("Token: \n", terminal.Written.ToString());
    }

    [Fact]
    public async Task ReadAsync_AnyFinish_TurnsRawModeOnThenOff()
    {
        var terminal = new FakeTerminal("x\r");

        await HiddenPrompt.ReadAsync(terminal, "", TestContext.Current.CancellationToken);

        Assert.Equal([true, false], terminal.Raw);
    }

    [Theory]
    [InlineData("abx\u007f\bc\n", "ac")]
    [InlineData("a\u007f\u007f\u007fb\r", "b")]
    [InlineData("a\U0001F511\u007f\r", "a")]
    public async Task ReadAsync_BackspaceOrDelete_RemovesOneWholeCharacter(string input, string expected) =>
        Assert.Equal(expected, await HiddenAsync(input));

    [Theory]
    [InlineData("ab\u001b[A\u001b[1;5Cc\u001bOHd\u0001\ttail\r", "abcd\ttail")]
    [InlineData("\u001bOP\u001bOQx\r", "x")]
    [InlineData("a\u001b[200~b\r", "ab")]
    public async Task ReadAsync_CsiAndSs3Sequences_AreDroppedAndControlCharactersFiltered(string input, string expected) =>
        Assert.Equal(expected, await HiddenAsync(input));

    [Fact]
    public async Task ReadAsync_EscapeSequenceSplitAcrossChunks_IsStillDropped() =>
        Assert.Equal("abcde", await HiddenAsync("ab\u001b", "[A", "c\u001b[1;5", "Cd\u0085e\r"));

    [Fact]
    public async Task ReadAsync_SurrogatePairSplitAcrossChunks_KeepsTheWholeCharacter() =>
        Assert.Equal("a\U0001F511b", await HiddenAsync("a\uD83D", "\uDD11b\r"));

    [Fact]
    public async Task ReadAsync_HighSurrogateThenEnter_GivesTheReplacementCharacter() =>
        Assert.Equal("a\uFFFD", await HiddenAsync("a\uD83D", "\r"));

    [Fact]
    public async Task ReadAsync_PairArrivingOneUtf16UnitPerChunk_KeepsTheWholeCharacterWithNoReplacement()
    {
        var value = await HiddenAsync("a", "\uD83D", "\uDE00", "b", "\r");

        Assert.Equal("a\U0001F600b", value);
        Assert.DoesNotContain('\uFFFD', value);
    }

    [Fact]
    public async Task ReadAsync_PairSplitAcrossTheEnterChunkBoundary_KeepsTheWholeCharacter() =>
        Assert.Equal("a\U0001F600", await HiddenAsync("a\uD83D", "\uDE00\r"));

    [Fact]
    public async Task ReadAsync_LoneHighSurrogateThenEnter_GivesOnlyTheReplacementCharacter() =>
        Assert.Equal("\uFFFD", await HiddenAsync("\uD83D", "\r"));

    [Fact]
    public async Task ReadAsync_WholePairInOneChunk_KeepsTheWholeCharacter() =>
        Assert.Equal("\U0001F600", await HiddenAsync("\U0001F600\r"));

    [Fact]
    public async Task ReadAsync_EnterAfterALoneEscape_FinishesThePrompt() =>
        Assert.Equal("ab", await HiddenAsync("ab\u001b", "\r"));

    [Fact]
    public async Task ReadAsync_TabInTheText_StaysInTheValue() =>
        Assert.Equal("a\tb", await HiddenAsync("a\tb\r"));

    [Theory]
    [InlineData("ab\u0003")]
    [InlineData("ab\u0004")]
    [InlineData("ab\u001b[1;\u0003")]
    public async Task ReadAsync_CtrlCOrCtrlD_CancelsAndRestoresTheTerminal(string input)
    {
        var terminal = new FakeTerminal(input);

        var failure = await Assert.ThrowsAsync<DaemonCliException>(async () => await HiddenPrompt.ReadAsync(terminal, "", TestContext.Current.CancellationToken));

        Assert.Equal("Canceled.", failure.Message);
        Assert.Equal([true, false], terminal.Raw);
    }

    [Fact]
    public async Task ReadAsync_TextAfterTheEnterInTheSameChunk_IsNotRead() =>
        Assert.Equal("ab", await HiddenAsync("ab\rcd"));

    [Theory]
    [InlineData("y", true)]
    [InlineData("Y", true)]
    [InlineData(" yes ", true)]
    [InlineData("YES", true)]
    [InlineData("", false)]
    [InlineData("n", false)]
    [InlineData("yeah", false)]
    [InlineData("ok", false)]
    public async Task StrictConfirmAsync_Answer_IsYesOnlyForYAndYes(string answer, bool expected)
    {
        var prompter = new ScriptedPrompter(answer);

        Assert.Equal(expected, await Confirmations.StrictAsync(prompter, "Add these jobs? [y/N]", TestContext.Current.CancellationToken));
        Assert.Equal(["Add these jobs? [y/N] "], prompter.Questions);
    }

    [Fact]
    public async Task StrictConfirmAsync_InputThatEndsFirst_IsNo() =>
        Assert.False(await Confirmations.StrictAsync(new ScriptedPrompter((string?)null), "Q? [y/N]", TestContext.Current.CancellationToken));

    [Theory]
    [InlineData("yes\nsecond\n", "yes")]
    [InlineData("\n", "")]
    [InlineData("y", "y")]
    [InlineData("a\r\nb\r\n", "a")]
    public async Task ReadLineAsync_PipedInput_GivesTheFirstLineWithoutItsLineFeed(string input, string expected)
    {
        var error = new StringWriter();
        var prompter = new StreamPrompter(new StringReader(input), error, () => false, null);

        Assert.Equal(expected, await prompter.ReadLineAsync("Continue? [Y/n] ", TestContext.Current.CancellationToken));
        Assert.Equal("Continue? [Y/n] ", error.ToString());
    }

    [Fact]
    public async Task ReadLineAsync_SeveralPipedAnswersWithNoFinalLineFeed_GivesEachLineInOrderThenNull()
    {
        var prompter = new StreamPrompter(new StringReader("first\r\nsecond\nlast"), new StringWriter(), () => false, null);
        var ct = TestContext.Current.CancellationToken;

        string?[] answers = [await prompter.ReadLineAsync("a ", ct), await prompter.ReadLineAsync("b ", ct), await prompter.ReadLineAsync("c ", ct), await prompter.ReadLineAsync("d ", ct)];

        Assert.Equal(["first", "second", "last", null], answers);
    }

    [Fact]
    public async Task ReadLineAsync_InputThatEndsWithNoLine_GivesNull()
    {
        var prompter = new StreamPrompter(new StringReader(""), new StringWriter(), () => false, null);

        Assert.Null(await prompter.ReadLineAsync("Q ", TestContext.Current.CancellationToken));
    }

    [Theory]
    [InlineData(true, true, true)]
    [InlineData(true, false, false)]
    [InlineData(false, true, false)]
    [InlineData(false, false, false)]
    public void IsTerminal_NeedsBothStdinAndStdoutToBeTerminals(bool stdin, bool stdout, bool expected) =>
        Assert.Equal(expected, StreamPrompter.IsTerminalOf(stdin, stdout));
}

internal sealed class ScriptedPrompter(params string?[] answers) : IPrompter
{
    private readonly Queue<string?> _answers = new(answers);

    public List<string> Questions { get; } = [];

    public List<string> Hidden { get; } = [];

    public bool Terminal { get; set; } = true;

    public Action<string>? OnQuestion { get; set; }

    public string? Stdin { get; set; }

    public void Enqueue(params string?[] answers)
    {
        foreach (var answer in answers)
            _answers.Enqueue(answer);
    }

    public bool IsTerminal => Terminal;

    public ValueTask<string?> ReadLineAsync(string question, CancellationToken ct)
    {
        Questions.Add(question);
        OnQuestion?.Invoke(question);
        return ValueTask.FromResult(_answers.TryDequeue(out var answer) ? answer : null);
    }

    public ValueTask<string> PromptHiddenAsync(string prompt, CancellationToken ct)
    {
        Hidden.Add(prompt);
        return ValueTask.FromResult(_answers.TryDequeue(out var answer) ? answer ?? "" : "");
    }
}
