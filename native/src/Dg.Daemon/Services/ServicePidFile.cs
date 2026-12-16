using System.Globalization;
using Dg.Core.Files;
using Dg.Core.Process;

namespace Dg.Daemon.Services;

/// <summary>The services/&lt;label&gt;.pid file of supervisor.ts.</summary>
public static class ServicePidFile
{
    public static string PathOf(string daemonDir, string label) => Path.Combine(daemonDir, "services", $"{label}.pid");

    /// <summary>The Bun conflict text when the file names a live process; a file with no live pid is removed.</summary>
    public static string? Stale(string daemonDir, string label)
    {
        var file = PathOf(daemonDir, label);
        string text;
        try
        {
            text = PrivateFile.ReadAllText(file);
        }
        catch (Exception ex) when (ex is FileNotFoundException or DirectoryNotFoundException)
        {
            return null;
        }
        var pid = JsParseInt(text);
        if (pid is not { } live || live <= 0 || live > int.MaxValue || !PidProbe.IsAlive((int)live))
        {
            File.Delete(file);
            return null;
        }
        return $"an earlier instance (pid {live.ToString(CultureInfo.InvariantCulture)}) is still running; stop it, or delete {file} if that pid is not the service";
    }

    public static void Write(string daemonDir, string label, int pid)
    {
        PrivateFile.EnsureDirectory(Path.Combine(daemonDir, "services"));
        PrivateFile.WriteAtomic(PathOf(daemonDir, label), System.Text.Encoding.ASCII.GetBytes(pid.ToString(CultureInfo.InvariantCulture)));
    }

    public static void Remove(string daemonDir, string label)
    {
        try
        {
            File.Delete(PathOf(daemonDir, label));
        }
        catch (DirectoryNotFoundException) { }
    }

    private static long? JsParseInt(string text)
    {
        var i = 0;
        while (i < text.Length && Dg.Core.Json.JsWhiteSpace.Is(text[i]))
            i++;
        var negative = false;
        if (i < text.Length && text[i] is '+' or '-')
            negative = text[i++] == '-';
        var start = i;
        long value = 0;
        while (i < text.Length && char.IsAsciiDigit(text[i]) && i - start < 18)
            value = value * 10 + (text[i++] - '0');
        return i == start ? null : negative ? -value : value;
    }
}
