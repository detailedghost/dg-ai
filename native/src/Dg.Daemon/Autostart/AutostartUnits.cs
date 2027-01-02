using System.Globalization;
using System.Text;

namespace Dg.Daemon.Autostart;

/// <summary>Port of the unit text builders of autostart.ts.</summary>
public static class AutostartUnits
{
    public static string SystemdText(AutostartSpec spec, IReadOnlyDictionary<string, string> xdgEnv)
    {
        ArgumentNullException.ThrowIfNull(spec);
        ArgumentNullException.ThrowIfNull(xdgEnv);
        var text = new StringBuilder();
        text.Append("[Unit]\nDescription=").Append(Description(spec.Name)).Append("\n\n[Service]\nExecStart=");
        AppendQuoted(text, spec.Argv);
        text.Append("\nRestart=on-failure\nRestartSec=5\n");
        if (spec.RestartPreventExitStatus is { Count: > 0 } codes)
            text.Append("RestartPreventExitStatus=").AppendJoin(' ', codes.Select(code => code.ToString(CultureInfo.InvariantCulture))).Append('\n');
        if (spec.GaveUpArgv is { } gaveUp)
        {
            text.Append("ExecStopPost=-");
            AppendQuoted(text, ["/bin/sh", "-c", GaveUpScript(spec.RestartPreventExitStatus ?? []), .. gaveUp]);
            text.Append('\n');
        }
        if (!string.IsNullOrEmpty(spec.DgHome))
            text.Append("Environment=\"DG_HOME=").Append(EnvironmentEscape(spec.DgHome)).Append("\"\n");
        foreach (var (key, value) in xdgEnv)
            text.Append("Environment=\"").Append(key).Append('=').Append(EnvironmentEscape(value)).Append("\"\n");
        return text.Append("\n[Install]\nWantedBy=default.target\n").ToString();
    }

    private static string GaveUpScript(IReadOnlyList<int> codes) =>
        $"case \"$EXIT_STATUS\" in {string.Join('|', codes.Select(code => code.ToString(CultureInfo.InvariantCulture)))}) exec \"$0\" \"$@\";; esac";

    private static void AppendQuoted(StringBuilder text, IReadOnlyList<string> argv)
    {
        for (var i = 0; i < argv.Count; i++)
            text.Append(i == 0 ? "\"" : " \"").Append(EnvironmentEscape(argv[i]).Replace("$", "$$", StringComparison.Ordinal)).Append('"');
    }

    public static string LaunchdText(AutostartSpec spec)
    {
        ArgumentNullException.ThrowIfNull(spec);
        var text = new StringBuilder();
        text.Append("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n")
            .Append("<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n")
            .Append("<plist version=\"1.0\">\n<dict>\n\t<key>Label</key>\n\t<string>")
            .Append(AutostartCommands.LaunchdLabel(spec.Name))
            .Append("</string>\n\t<key>ProgramArguments</key>\n\t<array>\n");
        foreach (var arg in spec.Argv)
            text.Append("\t\t<string>").Append(XmlEscape(arg)).Append("</string>\n");
        text.Append("\t</array>\n\t<key>RunAtLoad</key>\n\t<true/>\n\t<key>KeepAlive</key>\n\t<dict>\n")
            .Append("\t\t<key>SuccessfulExit</key>\n\t\t<false/>\n\t</dict>\n")
            .Append("\t<key>StandardOutPath</key>\n\t<string>").Append(XmlEscape(spec.LogPath)).Append("</string>\n")
            .Append("\t<key>StandardErrorPath</key>\n\t<string>").Append(XmlEscape(spec.LogPath)).Append("</string>\n");
        if (!string.IsNullOrEmpty(spec.DgHome))
            text.Append("\t<key>EnvironmentVariables</key>\n\t<dict>\n\t\t<key>DG_HOME</key>\n\t\t<string>")
                .Append(XmlEscape(spec.DgHome))
                .Append("</string>\n\t</dict>\n");
        return text.Append("</dict>\n</plist>\n").ToString();
    }

    public static string WindowsTaskXml(AutostartSpec spec)
    {
        ArgumentNullException.ThrowIfNull(spec);
        var command = spec.Argv.Count > 0 ? spec.Argv[0] : "";
        var args = string.Join(' ', WindowsTaskArgs(spec).Select(QuoteWindowsArg));
        return new StringBuilder()
            .Append("<?xml version=\"1.0\" encoding=\"UTF-16\"?>\n")
            .Append("<Task version=\"1.2\" xmlns=\"http://schemas.microsoft.com/windows/2004/02/mit/task\">\n")
            .Append("\t<Triggers>\n\t\t<LogonTrigger>\n\t\t\t<Enabled>true</Enabled>\n\t\t</LogonTrigger>\n\t</Triggers>\n")
            .Append("\t<Settings>\n\t\t<MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>\n")
            .Append("\t\t<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>\n\t\t<RestartOnFailure>\n")
            .Append("\t\t\t<Interval>PT1M</Interval>\n\t\t\t<Count>10</Count>\n\t\t</RestartOnFailure>\n\t</Settings>\n")
            .Append("\t<Actions Context=\"Author\">\n\t\t<Exec>\n\t\t\t<Command>")
            .Append(XmlEscape(command))
            .Append("</Command>\n\t\t\t<Arguments>")
            .Append(XmlEscape(args))
            .Append("</Arguments>\n\t\t</Exec>\n\t</Actions>\n</Task>\n")
            .ToString();
    }

    /// <summary>The task XML as UTF-16 LE with a byte order mark.</summary>
    public static byte[] WindowsTaskXmlBytes(AutostartSpec spec)
    {
        var text = WindowsTaskXml(spec);
        var bytes = new byte[2 + Encoding.Unicode.GetByteCount(text)];
        bytes[0] = 0xFF;
        bytes[1] = 0xFE;
        Encoding.Unicode.GetBytes(text, bytes.AsSpan(2));
        return bytes;
    }

    private static string Description(string name) =>
        name switch
        {
            "dg-phone" => "dg phone listener",
            "dg-daemon" => "dg daemon",
            _ => "undefined",
        };

    private static string EnvironmentEscape(string value) =>
        value.Replace("\\", "\\\\", StringComparison.Ordinal).Replace("\"", "\\\"", StringComparison.Ordinal).Replace("%", "%%", StringComparison.Ordinal);

    private static string XmlEscape(string value) =>
        value.Replace("&", "&amp;", StringComparison.Ordinal).Replace("<", "&lt;", StringComparison.Ordinal).Replace(">", "&gt;", StringComparison.Ordinal);

    private static List<string> WindowsTaskArgs(AutostartSpec spec)
    {
        var args = spec.Argv.Skip(1).ToList();
        if (string.IsNullOrEmpty(spec.DgHome))
            return args;
        var listen = args.IndexOf("listen");
        args.InsertRange(listen == -1 ? args.Count : listen + 1, ["--dg-home", spec.DgHome]);
        return args;
    }

    private static string QuoteWindowsArg(string arg)
    {
        if (arg.Length > 0 && arg.AsSpan().IndexOfAny(" \t\"") < 0)
            return arg;
        var result = new StringBuilder("\"");
        var backslashes = 0;
        foreach (var ch in arg)
        {
            if (ch == '\\')
            {
                backslashes++;
                continue;
            }
            if (ch == '"')
            {
                result.Append('\\', backslashes * 2 + 1).Append('"');
                backslashes = 0;
                continue;
            }
            result.Append('\\', backslashes).Append(ch);
            backslashes = 0;
        }
        return result.Append('\\', backslashes * 2).Append('"').ToString();
    }
}
