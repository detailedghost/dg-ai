using System.Globalization;
using System.Text;
using Dg.Daemon.Errors;

namespace Dg.Daemon.Commands.Job;

/// <summary>The prompt seam of common/node/prompt.ts.</summary>
public interface IPrompter
{
    /// <summary>True when stdin and stdout are both terminals.</summary>
    bool IsTerminal { get; }

    /// <summary>Writes the question to stderr and gives the next line, or null when stdin ends first.</summary>
    ValueTask<string?> ReadLineAsync(string question, CancellationToken ct);

    ValueTask<string> PromptHiddenAsync(string prompt, CancellationToken ct);
}

/// <summary>A terminal in raw mode that gives typed text in chunks.</summary>
public interface IRawTerminal
{
    void SetRawMode(bool on);

    void Write(string text);

    /// <summary>The next chunk of typed text, or null when the input ends.</summary>
    ValueTask<string?> ReadChunkAsync(CancellationToken ct);
}

/// <summary>promptHidden: raw mode, no echo, the escape, CSI and SS3 machine and the control-character filter.</summary>
public static class HiddenPrompt
{
    private enum Escape
    {
        None,
        Start,
        Csi,
        Ss3,
    }

    public static async ValueTask<string> ReadAsync(IRawTerminal terminal, string prompt, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(terminal);
        terminal.Write(prompt);
        terminal.SetRawMode(true);
        var value = new List<Rune>();
        var escape = Escape.None;
        try
        {
            var pending = "";
            while (await terminal.ReadChunkAsync(ct).ConfigureAwait(false) is { } read)
            {
                var chunk = pending + read;
                pending = "";
                if (chunk.Length > 0 && char.IsHighSurrogate(chunk[^1]))
                {
                    pending = chunk[^1..];
                    chunk = chunk[..^1];
                }
                foreach (var rune in chunk.EnumerateRunes())
                {
                    var c = rune.Value;
                    if (escape != Escape.None && c is '\r' or '\n' or 0x03 or 0x04)
                        escape = Escape.None;
                    if (escape != Escape.None)
                    {
                        if (escape == Escape.Start)
                            escape = c == '[' ? Escape.Csi : c == 'O' ? Escape.Ss3 : Escape.None;
                        else if (escape == Escape.Ss3 || c is >= '@' and <= '~')
                            escape = Escape.None;
                        continue;
                    }
                    switch (c)
                    {
                        case 0x1b:
                            escape = Escape.Start;
                            continue;
                        case '\r' or '\n':
                            return Text(value);
                        case 0x03 or 0x04:
                            throw new DaemonCliException("Canceled.");
                        case 0x7f or '\b':
                            if (value.Count > 0)
                                value.RemoveAt(value.Count - 1);
                            continue;
                    }
                    if (c == '\t' || Rune.GetUnicodeCategory(rune) != UnicodeCategory.Control)
                        value.Add(rune);
                }
            }
            throw new DaemonCliException("Canceled.");
        }
        finally
        {
            terminal.SetRawMode(false);
            terminal.Write("\n");
        }
    }

    private static string Text(List<Rune> runes)
    {
        var builder = new StringBuilder();
        foreach (var rune in runes)
            builder.Append(rune.ToString());
        return builder.ToString();
    }
}

/// <summary>The strictConfirm of job-source.ts and the questionConfirm of job-setup.ts.</summary>
public static class Confirmations
{
    public static async ValueTask<bool> StrictAsync(IPrompter prompter, string question, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(prompter);
        var line = await prompter.ReadLineAsync($"{question} ", ct).ConfigureAwait(false);
        return line?.Trim().ToLowerInvariant() is "y" or "yes";
    }

    public static async ValueTask<bool> QuestionAsync(IPrompter prompter, string question, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(prompter);
        ArgumentNullException.ThrowIfNull(question);
        var line = await prompter.ReadLineAsync($"{question} ", ct).ConfigureAwait(false);
        if (line is null)
            return false;
        var answer = line.Trim().ToLowerInvariant();
        return answer.Length == 0 ? !question.EndsWith("[y/N]", StringComparison.Ordinal) : answer.StartsWith('y');
    }
}

/// <summary>The stdin and stderr prompter: each line in order, a last line with no line feed, null only at end of input.</summary>
public sealed class StreamPrompter(TextReader input, TextWriter error, Func<bool> isTerminal, IRawTerminal? raw) : IPrompter
{
    public bool IsTerminal => isTerminal();

    public static bool IsTerminalOf(bool stdin, bool stdout) => stdin && stdout;

    public async ValueTask<string?> ReadLineAsync(string question, CancellationToken ct)
    {
        await error.WriteAsync(question).ConfigureAwait(false);
        await error.FlushAsync(ct).ConfigureAwait(false);
        return await input.ReadLineAsync(ct).ConfigureAwait(false);
    }

    public ValueTask<string> PromptHiddenAsync(string prompt, CancellationToken ct) =>
        HiddenPrompt.ReadAsync(raw ?? throw new DaemonCliException("Canceled."), prompt, ct);

    public static StreamPrompter System() =>
        new(Console.In, Console.Error, () => IsTerminalOf(!Console.IsInputRedirected, !Console.IsOutputRedirected), new ConsoleRawTerminal());
}

/// <summary>The console as a raw terminal: ReadKey with no echo, Ctrl-C read as input.</summary>
public sealed class ConsoleRawTerminal : IRawTerminal
{
    private bool _wasControlC;

    public void SetRawMode(bool on)
    {
        if (on)
        {
            _wasControlC = Console.TreatControlCAsInput;
            Console.TreatControlCAsInput = true;
        }
        else
        {
            Console.TreatControlCAsInput = _wasControlC;
        }
    }

    public void Write(string text)
    {
        Console.Error.Write(text);
        Console.Error.Flush();
    }

    public ValueTask<string?> ReadChunkAsync(CancellationToken ct)
    {
        var key = Console.ReadKey(intercept: true);
        var text = key.Key switch
        {
            ConsoleKey.Enter => "\r",
            ConsoleKey.Backspace => "\b",
            _ => key.KeyChar == '\0' ? "" : key.KeyChar.ToString(),
        };
        return ValueTask.FromResult<string?>(text);
    }
}
