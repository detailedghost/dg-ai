using Dg.Daemon.Crypto;

namespace Dg.Daemon.Tests.Crypto;

public sealed class SecretServiceUnlockTests : IDisposable
{
    private readonly string _directory = Directory.CreateTempSubdirectory("dg-secret-unlock-").FullName;

    public void Dispose() => Directory.Delete(_directory, recursive: true);

    [Fact]
    public void Lookup_LockedCollectionWithNoDisplay_DismissesThePromptAndDoesNotStore()
    {
        Assert.SkipWhen(!OperatingSystem.IsLinux(), "the Secret Service unlock path is Linux");
        WriteTool("gdbus", """
            #!/bin/sh
            printf '%s\n' "$*" >> "$DIR/gdbus.txt"
            case "$*" in
                *NameHasOwner*) echo "(true,)" ;;
                *ReadAlias*) echo "(objectpath '/org/freedesktop/secrets/collection/login',)" ;;
                *Locked*) echo "(<true>,)" ;;
                *Service.Unlock*) echo "([], objectpath '/org/freedesktop/secrets/prompt/p0')" ;;
                *Prompt.Prompt*) echo prompted >> "$DIR/prompted"; sleep 30 ;;
                *Prompt.Dismiss*) echo dismissed >> "$DIR/dismissed" ;;
                *) exit 1 ;;
            esac
            """);
        WriteTool("secret-tool", """
            #!/bin/sh
            printf '%s\n' "$@" >> "$DIR/argv.txt"
            if [ "$1" = "lookup" ]; then
                echo "secret-tool: collection is locked" >&2
                exit 1
            fi
            if [ "$1" = "store" ]; then
                echo stored >> "$DIR/stored"
                exit 0
            fi
            exit 2
            """);
        var env = new Dictionary<string, string?>(StringComparer.Ordinal) { ["PATH"] = _directory };

        var lookup = new SecretToolBackend("acct", env).Lookup();

        Assert.Equal(KeychainStatus.Unreachable, lookup.Status);
        Assert.Contains("Prompt.Dismiss", File.ReadAllText(Path.Combine(_directory, "gdbus.txt")), StringComparison.Ordinal);
        Assert.False(File.Exists(Path.Combine(_directory, "prompted")));
        Assert.False(File.Exists(Path.Combine(_directory, "stored")));
        Assert.DoesNotContain("store", File.ReadAllText(Path.Combine(_directory, "argv.txt")), StringComparison.Ordinal);
    }

    private void WriteTool(string name, string script)
    {
        var path = Path.Combine(_directory, name);
        File.WriteAllText(path, script.Replace("$DIR", _directory, StringComparison.Ordinal));
        if (!OperatingSystem.IsWindows())
            File.SetUnixFileMode(path, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
    }
}
