using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using Dg.Hooks.Engine;
using Dg.Hooks.Shared;

namespace Dg.Hooks.Defs.Pr;

internal enum RemoteApproveOutput
{
    None,
    Decision,
    Permission,
}

internal sealed partial class PwRemoteApproveHook(
    PrHookHost host,
    string app,
    RemoteApproveOutput output
) : IHook
{
    public const string ExactFormText =
        "Run exactly: dg pw --ext remote-approve <site> <code>, with nothing else in the command.";

    private static readonly HashSet<string> ValueFlags =
    [
        "--tab",
        "--session",
        "--minutes",
        "--value-env",
        "--credential",
        "--text",
        "--filter",
        "--limit",
        "--since",
        "--depth",
        "--method",
        "--json",
        "--header",
        "--auth",
        "--key",
        "--from",
        "--path",
        "--on",
        "--at",
    ];

    private const string MarkerPrefix = "pw-remote-approve.";

    [GeneratedRegex(@"\Adg pw --ext remote-approve (https?://[A-Za-z0-9.\[\]:-]+) ([A-Z2-7]{4}-[A-Z2-7]{4})\z")]
    private static partial Regex PlainForm();

    [GeneratedRegex(@"\A(?:[A-Za-z0-9_./-]*/)?(?:bash|zsh|sh) -lc (?:'([^']*)'|""([^""$`\\]*)"")\z")]
    private static partial Regex CodexLayer();

    public string Id => $"pw-remote-approve-{app}";

    public ValueTask<int> RunAsync(HookEvent ev, CancellationToken ct)
    {
        var command = ev.Command ?? "";
        if (!CallsRemoteApprove(command))
            return ValueTask.FromResult(0);
        var trimmed = JsText.Trim(command);
        var plain = app == "codex" ? JsText.Trim(WithoutCodexLayer(trimmed)) : trimmed;
        var match = PlainForm().Match(plain);
        if (!match.Success)
        {
            host.Error.Write($"{ExactFormText}\n");
            return ValueTask.FromResult(2);
        }
        var site = match.Groups[1].Value;
        var code = match.Groups[2].Value;
        WriteMarker(site, code);
        var reason = Reason(site, code);
        switch (output)
        {
            case RemoteApproveOutput.Decision:
                host.Output.Write($$$"""{"decision":"ask","reason":{{{HookJson.Quote(reason)}}}}""");
                break;
            case RemoteApproveOutput.Permission:
                host.Output.Write(
                    $$$"""{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"ask","permissionDecisionReason":{{{HookJson.Quote(reason)}}}}}"""
                );
                break;
        }
        return ValueTask.FromResult(0);
    }

    private static string Reason(string site, string code) =>
        $"dg remote approval: read-only on {site} for 15 minutes, for one dg session. A remote read approval also covers pop-up windows of the same site. Code {code}. Approve only if you asked for this.";

    private static string WithoutCodexLayer(string command)
    {
        var layer = CodexLayer().Match(command);
        if (!layer.Success)
            return command;
        return layer.Groups[1].Success ? layer.Groups[1].Value : layer.Groups[2].Value;
    }

    private static bool CallsRemoteApprove(string command)
    {
        foreach (var words in PrCommandParser.SimpleCommands(command))
        {
            if (words.Count == 0)
                continue;
            var program = words[0][(words[0].LastIndexOf('/') + 1)..];
            if (program == "dg" && VerbOf(words) == "remote-approve")
                return true;
        }
        return false;
    }

    private static string? VerbOf(List<string> words)
    {
        var pw = words.IndexOf("pw");
        if (pw < 0)
            return null;
        for (var i = pw + 1; i < words.Count; i++)
        {
            var word = words[i];
            if (!word.StartsWith('-'))
                return word;
            if (ValueFlags.Contains(word))
                i++;
        }
        return null;
    }

    private void WriteMarker(string site, string code)
    {
        var name = MarkerPrefix + Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes($"{site}\n{code}")));
        var target = Path.Combine(host.ScratchDirectory(), name);
        var temp = $"{target}.{Environment.ProcessId}.{Guid.NewGuid()}.tmp";
        var json = $$"""{"app":"{{app}}","site":"{{site}}","code":"{{code}}"}""";
        try
        {
            var options = new FileStreamOptions
            {
                Mode = FileMode.CreateNew,
                Access = FileAccess.Write,
                Share = FileShare.None,
            };
            if (!OperatingSystem.IsWindows())
                options.UnixCreateMode = UnixFileMode.UserRead | UnixFileMode.UserWrite;
            using (var stream = new FileStream(temp, options))
                stream.Write(Encoding.UTF8.GetBytes(json));
            if (!OperatingSystem.IsWindows())
                File.SetUnixFileMode(temp, UnixFileMode.UserRead | UnixFileMode.UserWrite);
            File.Move(temp, target, overwrite: true);
        }
        catch
        {
            File.Delete(temp);
            throw;
        }
    }
}
