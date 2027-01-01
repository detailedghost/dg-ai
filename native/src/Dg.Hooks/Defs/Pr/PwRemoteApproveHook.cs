using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using Dg.Core.Url;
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

    private const string MarkerPrefix = "pw-remote-approve.";
    private static readonly TimeSpan MarkerMaxAge = TimeSpan.FromMinutes(10);

    /// <summary>Other white space at an end is part of an argument for the shell.</summary>
    private static readonly char[] ShellBlanks = [' ', '\t', '\n'];

    [GeneratedRegex(@"\Adg pw --ext remote-approve (https?://[A-Za-z0-9.:-]+) ([A-Z2-7]{4}-[A-Z2-7]{4})\z")]
    private static partial Regex PlainForm();

    [GeneratedRegex(@"\\\r?\n")]
    private static partial Regex LineJoin();

    [GeneratedRegex(@"(?<![A-Za-z0-9_-])remote-approve(?![A-Za-z0-9_-])")]
    private static partial Regex Verb();

    public string Id => $"pw-remote-approve-{app}";

    public ValueTask<int> RunAsync(HookEvent ev, CancellationToken ct)
    {
        var command = ev.Command ?? "";
        if (!HoldsVerb(command))
            return ValueTask.FromResult(0);
        var match = PlainForm().Match(command.Trim(ShellBlanks));
        if (!match.Success || !WhatwgUrl.TryParse(match.Groups[1].Value, out _))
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

    private static bool HoldsVerb(string command) =>
        Verb()
            .IsMatch(
                LineJoin()
                    .Replace(command, "")
                    .Replace("'", "", StringComparison.Ordinal)
                    .Replace("\"", "", StringComparison.Ordinal)
                    .Replace("\\", "", StringComparison.Ordinal)
            );

    private static void RemoveExpiredMarkers(string folder)
    {
        try
        {
            var oldest = DateTime.UtcNow - MarkerMaxAge;
            foreach (var file in Directory.EnumerateFiles(folder, MarkerPrefix + "*"))
            {
                if (File.GetLastWriteTimeUtc(file) < oldest)
                    File.Delete(file);
            }
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
    }

    private void WriteMarker(string site, string code)
    {
        var name = MarkerPrefix + Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes($"{site}\n{code}")));
        var folder = host.ScratchDirectory();
        RemoveExpiredMarkers(folder);
        var target = Path.Combine(folder, name);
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
