namespace Dg.Core.Process;

public static class SetsidWord
{
    public const string Name = "--dg-setsid-exec";
    public const string Group = "group";
    public const string Detach = "detach";

    private const int ExecFailed = 126;
    private const int Stdin = 0;
    private const int Stderr = 2;

    public static int? TryRun(ReadOnlySpan<string> args)
    {
        if (OperatingSystem.IsWindows() || args.Length < 3 || args[0] != Name)
            return null;
        var detach = args[1] == Detach;
        var argv = args[2..].ToArray();
        Posix.setsid();
        Posix.signal(Posix.SigPipe, 0);
        if (detach)
            RedirectToNull();
        Posix.Exec(argv);
        return ExecFailed;
    }

    private static void RedirectToNull()
    {
        using var devNull = File.OpenHandle("/dev/null", FileMode.Open, FileAccess.ReadWrite);
        var fd = (int)devNull.DangerousGetHandle();
        for (var target = Stdin; target <= Stderr; target++)
            Posix.dup2(fd, target);
    }
}
