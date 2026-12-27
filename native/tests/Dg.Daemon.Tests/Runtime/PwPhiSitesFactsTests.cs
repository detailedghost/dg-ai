using Dg.Daemon.Sessions;
using Dg.Daemon.Sockets;
using Dg.Daemon.State;
using Dg.Daemon.Store;

namespace Dg.Daemon.Tests.Runtime;

public sealed class PwPhiSitesFactsTests : IDisposable
{
    private static readonly DateTimeOffset Now = new(2026, 5, 6, 7, 8, 9, TimeSpan.Zero);
    private readonly StoreHome _home = new();
    private readonly RuntimeProbe _probe = new();

    public void Dispose()
    {
        _home.Dispose();
        _probe.Dispose();
    }

    private PhiSitesRead Read(string? config)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(_home.Paths.ConfigTomlPath)!);
        if (config is null)
            File.Delete(_home.Paths.ConfigTomlPath);
        else
            File.WriteAllText(_home.Paths.ConfigTomlPath, config);
        var facts = MessageFactsTable.For(new SocketFrameReceived(1, new byte[] { (byte)'{', (byte)'}' }), Now, _probe.Logger, new FactSources(_home.Paths));
        return facts.PwPhiSites!();
    }

    [Fact]
    public void Read_OfAListedConfig_GivesTheSites()
    {
        var read = Read("[pw]\nphi_sites = [\"https://chart.phi.test\"]\n");

        Assert.False(read.Unreadable);
        Assert.Equal(["https://chart.phi.test"], read.Sites);
    }

    [Fact]
    public void Read_WithNoConfigFile_GivesNoSites()
    {
        var read = Read(null);

        Assert.False(read.Unreadable);
        Assert.Empty(read.Sites);
    }

    [Fact]
    public void Read_OfAConfigThatDoesNotParse_IsUnreadable()
    {
        Assert.True(Read("[pw\nphi_sites = ").Unreadable);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void Read_ThroughALinkToNothing_IsUnreadable(bool folder)
    {
        if (OperatingSystem.IsWindows())
            return;
        Read(null);
        var file = _home.Paths.ConfigTomlPath;
        var link = folder ? Path.GetDirectoryName(file)! : file;
        if (folder)
            Directory.Delete(link, true);
        File.CreateSymbolicLink(link, link + ".gone");

        var facts = MessageFactsTable.For(new SocketFrameReceived(1, new byte[] { (byte)'{', (byte)'}' }), Now, _probe.Logger, new FactSources(_home.Paths));

        Assert.True(facts.PwPhiSites!().Unreadable);
    }

    [Fact]
    public void Read_WhenTheConfigFolderIsAFile_IsUnreadable()
    {
        Read(null);
        var folder = Path.GetDirectoryName(_home.Paths.ConfigTomlPath)!;
        Directory.Delete(folder, true);
        File.WriteAllText(folder, "");

        var facts = MessageFactsTable.For(new SocketFrameReceived(1, new byte[] { (byte)'{', (byte)'}' }), Now, _probe.Logger, new FactSources(_home.Paths));

        Assert.True(facts.PwPhiSites!().Unreadable);
    }

    [Fact]
    public void Read_WithNoConfigFileInALinkedFolder_GivesNoSites()
    {
        if (OperatingSystem.IsWindows())
            return;
        Read(null);
        var folder = Path.GetDirectoryName(_home.Paths.ConfigTomlPath)!;
        Directory.Move(folder, folder + ".real");
        File.CreateSymbolicLink(folder, folder + ".real");

        var read = Read(null);

        Assert.False(read.Unreadable);
        Assert.Empty(read.Sites);
    }

    [Fact]
    public void Read_OfAConfigWithABadSiteKey_IsUnreadable()
    {
        Assert.True(Read("[pw]\nphi_sites = [\"not a site\"]\n").Unreadable);
    }

    [Fact]
    public void For_AFrame_ReadsTheFileOnlyWhenTheReaderIsCalled()
    {
        Directory.CreateDirectory(Path.GetDirectoryName(_home.Paths.ConfigTomlPath)!);
        File.WriteAllText(_home.Paths.ConfigTomlPath, "[pw]\nphi_sites = [\"https://a.phi.test\"]\n");
        var facts = MessageFactsTable.For(new SocketFrameReceived(1, new byte[] { (byte)'{', (byte)'}' }), Now, _probe.Logger, new FactSources(_home.Paths));

        File.WriteAllText(_home.Paths.ConfigTomlPath, "[pw]\nphi_sites = [\"https://b.phi.test\"]\n");

        Assert.Equal(["https://b.phi.test"], facts.PwPhiSites!().Sites);
    }
}
