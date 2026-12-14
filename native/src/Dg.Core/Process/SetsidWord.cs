namespace Dg.Core.Process;

public static class SetsidWord
{
    public const string Name = "--dg-setsid-exec";
    public const string Group = "group";
    public const string Detach = "detach";

    /// <summary>Names the variables the hop carries only to start a JIT host; the hop removes them before exec.</summary>
    public const string UnsetVariable = "DG_SETSID_UNSET";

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
        DropCarried();
        Posix.Exec(argv);
        return ExecFailed;
    }

    private static void DropCarried()
    {
        if (Environment.GetEnvironmentVariable(UnsetVariable) is { Length: > 0 } names)
        {
            foreach (var name in names.Split(',', StringSplitOptions.RemoveEmptyEntries))
                Posix.unsetenv(name);
        }
        Posix.unsetenv(UnsetVariable);
    }

    private static void RedirectToNull()
    {
        using var devNull = File.OpenHandle("/dev/null", FileMode.Open, FileAccess.ReadWrite);
        var fd = (int)devNull.DangerousGetHandle();
        for (var target = Stdin; target <= Stderr; target++)
            Posix.dup2(fd, target);
    }
}
