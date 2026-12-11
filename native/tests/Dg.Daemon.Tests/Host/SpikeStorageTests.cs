namespace Dg.Daemon.Tests.Host;

public sealed class SpikeStorageTests(ServeHarness serve) : IClassFixture<ServeHarness>
{
    private const int WalHeaderOffset = 18;
    private const byte WalFormat = 2;

    [Fact]
    public void Serve_AfterReady_LeavesOneSqliteFileInWalMode()
    {
        var magic = "SQLite format 3\0"u8.ToArray();

        var walFiles = Directory
            .EnumerateFiles(serve.Root, "*", SearchOption.AllDirectories)
            .Where(path => IsSqlite(path, magic))
            .Where(IsWal)
            .ToArray();

        Assert.Single(walFiles);
    }

    private static byte[] Header(string path)
    {
        using var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
        var header = new byte[WalHeaderOffset + 2];
        var read = stream.Read(header);
        return read == header.Length ? header : [];
    }

    private static bool IsSqlite(string path, byte[] magic) =>
        Header(path) is { Length: > 0 } header && header.AsSpan(0, magic.Length).SequenceEqual(magic);

    private static bool IsWal(string path) =>
        Header(path) is { Length: > 0 } header && header[WalHeaderOffset] == WalFormat && header[WalHeaderOffset + 1] == WalFormat;
}
