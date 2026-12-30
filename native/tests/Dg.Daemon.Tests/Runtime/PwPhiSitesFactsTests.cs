using System.Text;
using Dg.Core.Credentials;
using Dg.Daemon.Sessions;
using Dg.Daemon.Sockets;
using Dg.Daemon.State;
using Dg.Daemon.Store;
using Dg.Daemon.Wire;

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

    private const string PwExtRequest = """{"type":"cli-pw-ext-request","requestId":"r-1","request":{"verb":"current"}}""";

    private MessageFacts For(string frame) =>
        MessageFactsTable.For(new SocketFrameReceived(1, Encoding.UTF8.GetBytes(frame)), Now, _probe.Logger, new FactSources(_home.Paths));

    private PhiSitesRead Read(string? config)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(_home.Paths.ConfigTomlPath)!);
        if (config is null)
            File.Delete(_home.Paths.ConfigTomlPath);
        else
            File.WriteAllText(_home.Paths.ConfigTomlPath, config);
        var facts = For(PwExtRequest);
        return facts.PwPhiSites!.Value;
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

        var facts = For(PwExtRequest);

        Assert.True(facts.PwPhiSites!.Value.Unreadable);
    }

    [Fact]
    public void Read_WhenTheConfigFolderIsAFile_IsUnreadable()
    {
        Read(null);
        var folder = Path.GetDirectoryName(_home.Paths.ConfigTomlPath)!;
        Directory.Delete(folder, true);
        File.WriteAllText(folder, "");

        var facts = For(PwExtRequest);

        Assert.True(facts.PwPhiSites!.Value.Unreadable);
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
    public void For_APwExtRequest_KeepsTheListOfThatMoment()
    {
        Read("[pw]\nphi_sites = [\"https://a.phi.test\"]\n");
        var facts = For(PwExtRequest);

        File.WriteAllText(_home.Paths.ConfigTomlPath, "[pw]\nphi_sites = [\"https://b.phi.test\"]\n");

        Assert.Equal(["https://a.phi.test"], facts.PwPhiSites!.Value.Sites);
    }

    [Fact]
    public void For_APwExtRequestWithAnEscapedType_ReadsTheList()
    {
        Read("[pw]\nphi_sites = [\"https://a.phi.test\"]\n");

        Assert.Equal(["https://a.phi.test"], For("""{"type":"cli-pw-ext-reques\u0074","requestId":"r-1","request":{"verb":"current"}}""").PwPhiSites?.Sites);
    }

    [Theory]
    [InlineData("{}")]
    [InlineData("not json")]
    [InlineData("""{"type":"cli-pw-ext-cancel","requestId":"r-1"}""")]
    [InlineData("""{"type":"cli-proto-request","requestId":"r-1","note":"cli-pw-ext-request"}""")]
    [InlineData("""{"type":"message","text":"cli-pw-ext-request"}""")]
    public void For_AFrameThatDoesNotNameAPwExtRequest_ReadsNoList(string frame)
    {
        Read("[pw]\nphi_sites = [\"https://a.phi.test\"]\n");

        Assert.Null(For(frame).PwPhiSites);
    }

    [Theory]
    [InlineData("""{"type":"keepalive","sessionId":"s-1"}""")]
    [InlineData("""{"type":"keepaliv\u0065","sessionId":"s-1"}""")]
    public void For_AKeepalive_ReadsTheList(string frame)
    {
        Read("[pw]\nphi_sites = [\"https://a.phi.test\"]\n");

        Assert.Equal(["https://a.phi.test"], For(frame).PwPhiSites?.Sites);
    }

    [Fact]
    public void For_AHandshake_ReadsTheList()
    {
        Read("[pw]\nphi_sites = [\"https://a.phi.test\"]\n");

        var facts = MessageFactsTable.For(new HandshakeReceived(1, new ConnectHandshake("s-1", new Secret("t"), 1, null, null)), Now, _probe.Logger, new FactSources(_home.Paths));

        Assert.Equal(["https://a.phi.test"], facts.PwPhiSites?.Sites);
    }

    [Fact]
    public void For_OtherSocketMessages_ReadNoList()
    {
        Read("[pw]\nphi_sites = [\"https://a.phi.test\"]\n");

        var facts = MessageFactsTable.For(new SessionCreated("s-1", 1), Now, _probe.Logger, new FactSources(_home.Paths));

        Assert.Null(facts.PwPhiSites);
    }
}
