using System.Runtime.Versioning;
using System.Text;
using Dg.Core.Daemon;
using Dg.Core.Redact;

namespace Dg.Core.Tests.Daemon;

[Collection(SharedSecretRegistryCollection.Name)]
public sealed class OwnerTokenTests : IDisposable
{
    private const string File = "handle/secret-files.json";

    public OwnerTokenTests() => SecretRegistry.Default.Clear();

    public void Dispose() => SecretRegistry.Default.Clear();

    public static TheoryData<string> RowNames() => DaemonFixtures.RowNames(File, "ownerToken");

    [Theory]
    [MemberData(nameof(RowNames))]
    public void Read_FileWrittenByBun_GivesTheBunValue(string name)
    {
        using var home = new DaemonTestHome();
        Directory.CreateDirectory(home.Paths.DaemonDir);
        var row = DaemonFixtures.Row(File, name, "ownerToken");
        System.IO.File.WriteAllBytes(OwnerToken.PathFor(home.Paths), Encoding.UTF8.GetBytes(row.GetProperty("content").GetString()!));

        var token = OwnerToken.Read(home.Paths);

        Assert.Equal(row.Text("expected"), token);
    }

    [Fact]
    public void Read_MissingFile_GivesNull()
    {
        using var home = new DaemonTestHome();

        Assert.Null(OwnerToken.Read(home.Paths));
    }

    [Fact]
    public void Ensure_NoFile_MintsTheBase64UrlTokenAndWritesItWithoutNewline()
    {
        using var home = new DaemonTestHome();

        var token = OwnerToken.Ensure(home.Paths);

        Assert.Matches("^[A-Za-z0-9_-]{43}$", token);
        Assert.Equal(Encoding.UTF8.GetBytes(token), System.IO.File.ReadAllBytes(OwnerToken.PathFor(home.Paths)));
    }

    [Fact]
    [UnsupportedOSPlatform("windows")]
    public void Ensure_NoFile_WritesFileMode0600AndDirectoryMode0700()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix file modes");
        using var home = new DaemonTestHome();

        OwnerToken.Ensure(home.Paths);

        Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite, System.IO.File.GetUnixFileMode(OwnerToken.PathFor(home.Paths)));
        Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute, System.IO.File.GetUnixFileMode(home.Paths.DaemonDir));
    }

    [Fact]
    public void Ensure_NoFile_LeavesOnlyTheTokenFileInTheDirectory()
    {
        using var home = new DaemonTestHome();

        OwnerToken.Ensure(home.Paths);

        Assert.Equal([OwnerToken.PathFor(home.Paths)], Directory.GetFileSystemEntries(home.Paths.DaemonDir));
    }

    [Fact]
    public void Ensure_ExistingFile_ReturnsTheStoredTokenAndKeepsTheFile()
    {
        using var home = new DaemonTestHome();
        var first = OwnerToken.Ensure(home.Paths);

        var second = OwnerToken.Ensure(home.Paths);

        Assert.Equal(first, second);
    }

    [Fact]
    public void Ensure_EmptyFile_MintsANewToken()
    {
        using var home = new DaemonTestHome();
        Directory.CreateDirectory(home.Paths.DaemonDir);
        System.IO.File.WriteAllText(OwnerToken.PathFor(home.Paths), "  \n");

        var token = OwnerToken.Ensure(home.Paths);

        Assert.Matches("^[A-Za-z0-9_-]{43}$", token);
        Assert.Equal(token, OwnerToken.Read(home.Paths));
    }

    [Fact]
    public void Mint_EachCall_GivesADifferentBase64UrlToken()
    {
        var first = OwnerToken.Mint();
        var second = OwnerToken.Mint();

        Assert.Matches("^[A-Za-z0-9_-]{43}$", first);
        Assert.NotEqual(first, second);
    }

    [Fact]
    public void Ensure_MintedToken_IsMaskedByALaterRedactionCall()
    {
        using var home = new DaemonTestHome();

        var token = OwnerToken.Ensure(home.Paths);

        Assert.Equal("seen [redacted] here", Redaction.Text($"seen {token} here"));
    }

    [Fact]
    public void Ensure_ExistingFile_NotesTheTokenInTheRegistry()
    {
        using var home = new DaemonTestHome();
        var token = OwnerToken.Ensure(home.Paths);
        SecretRegistry.Default.Clear();

        OwnerToken.Ensure(home.Paths);

        Assert.Equal("seen [redacted] here", Redaction.Text($"seen {token} here"));
    }

    [Fact]
    public void Read_FileWithToken_NotesTheTokenInTheRegistry()
    {
        using var home = new DaemonTestHome();
        Directory.CreateDirectory(home.Paths.DaemonDir);
        var token = new string('k', 8) + "-owner-token-value";
        System.IO.File.WriteAllText(OwnerToken.PathFor(home.Paths), token + "\n");

        OwnerToken.Read(home.Paths);

        Assert.Equal("seen [redacted] here", Redaction.Text($"seen {token} here"));
    }

    [Fact]
    public void Mint_NotesTheTokenInTheRegistry()
    {
        var token = OwnerToken.Mint();

        Assert.Equal("seen [redacted] here", Redaction.Text($"seen {token} here"));
    }

    [Fact]
    public void Read_FileOfOnlyWhiteSpace_GivesNullAndNotesNothing()
    {
        using var home = new DaemonTestHome();
        Directory.CreateDirectory(home.Paths.DaemonDir);
        System.IO.File.WriteAllText(OwnerToken.PathFor(home.Paths), " \n\t ");

        Assert.Null(OwnerToken.Read(home.Paths));
    }

    [Fact]
    public void Ensure_DaemonDirectoryIsAFile_Throws()
    {
        using var home = new DaemonTestHome();
        Directory.CreateDirectory(Path.GetDirectoryName(home.Paths.DaemonDir)!);
        System.IO.File.WriteAllText(home.Paths.DaemonDir, "blocker");

        Assert.ThrowsAny<IOException>(() => OwnerToken.Ensure(home.Paths));
    }

    [Fact]
    public void Ensure_TokenWrittenWithSurroundingWhiteSpace_ReturnsItTrimmed()
    {
        using var home = new DaemonTestHome();
        Directory.CreateDirectory(home.Paths.DaemonDir);
        System.IO.File.WriteAllText(OwnerToken.PathFor(home.Paths), "\n  stored-token-value \r\n");

        Assert.Equal("stored-token-value", OwnerToken.Ensure(home.Paths));
    }
}
