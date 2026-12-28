using System.Globalization;
using System.Text;
using Dg.Core.Files;
using Dg.Core.Paths;

namespace Dg.Daemon.Serve;

/// <summary>
/// The last reason <c>dg daemon serve</c> exited before it became healthy.
/// Start and doctor read it; they do not resolve keys themselves.
/// </summary>
public static class DaemonStartFailure
{
    public const string FileName = "start-failure";

    public readonly record struct Record(int ExitCode, string Message);

    public static string PathFor(DgPaths paths)
    {
        ArgumentNullException.ThrowIfNull(paths);
        return Path.Combine(paths.DaemonDir, FileName);
    }

    public static void Write(DgPaths paths, int exitCode, string message)
    {
        ArgumentNullException.ThrowIfNull(paths);
        ArgumentNullException.ThrowIfNull(message);
        try
        {
            PrivateFile.EnsureDirectory(paths.DaemonDir);
            var text = string.Create(CultureInfo.InvariantCulture, $"{exitCode}\n{message}\n");
            PrivateFile.WriteAtomic(PathFor(paths), Encoding.UTF8.GetBytes(text));
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
        }
    }

    public static void TryWrite(IReadOnlyDictionary<string, string?> env, int exitCode, string message)
    {
        ArgumentNullException.ThrowIfNull(env);
        try
        {
            Write(DgPaths.Resolve(DgPathSeams.Current(env)).GetOrThrow(), exitCode, message);
        }
        catch (Exception ex) when (ex is not OutOfMemoryException)
        {
        }
    }

    public static void Clear(DgPaths paths)
    {
        ArgumentNullException.ThrowIfNull(paths);
        try
        {
            File.Delete(PathFor(paths));
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
        }
    }

    public static Record? Read(DgPaths paths)
    {
        ArgumentNullException.ThrowIfNull(paths);
        try
        {
            var text = PrivateFile.ReadAllText(PathFor(paths)).ReplaceLineEndings("\n");
            var split = text.IndexOf('\n');
            if (split <= 0)
                return null;
            if (!int.TryParse(text.AsSpan(0, split), NumberStyles.None, CultureInfo.InvariantCulture, out var code))
                return null;
            var message = text[(split + 1)..].Trim();
            return message.Length == 0 ? null : new Record(code, message);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return null;
        }
    }
}
