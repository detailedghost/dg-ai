using Dg.Core.Credentials;
using Dg.Core.Json;
using Dg.Daemon.Crypto;
using Dg.Daemon.Store;

namespace Dg.Daemon.Tests.Rig;

internal sealed class CredentialsRig : IDisposable
{
    private readonly bool _ownsHome;

    private CredentialsRig(StoreHome home, bool ownsHome, StoreRig? store, CredentialsOpened opened, ScriptedRandom random, ManualTimeProvider time)
    {
        Home = home;
        _ownsHome = ownsHome;
        Daemon = store;
        Opened = opened;
        Random = random;
        Time = time;
    }

    public StoreHome Home { get; }

    public StoreRig? Daemon { get; }

    public CredentialsOpened Opened { get; }

    public CredentialsInterpreter Interpreter => Opened.Interpreter;

    public ScriptedRandom Random { get; }

    public ManualTimeProvider Time { get; }

    public List<IDaemonMessage> Posted { get; } = [];

    public DateTimeOffset Now => Time.GetUtcNow();

    public string DbPath => Home.Paths.CredentialsDbPath;

    public static CredentialsRig Open(
        StoreHome? home = null,
        ScriptedRandom? random = null,
        ManualTimeProvider? time = null,
        Func<StoreSeams, StoreSeams>? tweak = null
    )
    {
        var owned = home ?? new StoreHome();
        var script = random ?? ScriptedRandom.Counting();
        var clock = time ?? new ManualTimeProvider(TestStates.Epoch);
        var daemon = StoreRig.Open(owned, script, clock, tweak);
        var seams = new StoreSeams(owned.Env) { Random = script, Time = clock };
        if (tweak is not null)
            seams = tweak(seams);
        var opened = CredentialsBootstrap.Open(owned.Paths, daemon.Opened.Meta, seams);
        return new CredentialsRig(owned, home is null, daemon, opened, script, clock);
    }

    public static CredentialsOpened OpenAgainst(StoreHome home, CryptoMeta kek, StoreSeams? seams = null) =>
        CredentialsBootstrap.Open(home.Paths, kek, seams ?? new StoreSeams(home.Env));

    public T Run<T>(ICredentialsEffect effect)
        where T : IDaemonMessage =>
        Assert.IsType<T>(Interpreter.Run(effect, new Poster(Posted)));

    public void Set(string name, string value, JsValue? meta = null, DateTimeOffset? at = null) =>
        Run<CredentialsAcked>(new SetCredential(name, new Secret(value), meta ?? EmptyMeta, at ?? Now));

    public CredentialRecord? Get(string name) => Run<CredentialRead>(new GetCredential(name)).Record;

    public IReadOnlyList<CredentialSummary> List() => Run<CredentialsListed>(new ListCredentials()).Entries;

    public bool Delete(string name) => Run<CredentialDeleted>(new DeleteCredential(name)).Existed;

    public Secret CreateGrant(string prefix, DateTimeOffset? at = null) =>
        Run<GrantCreated>(new CreateGrant(prefix, at ?? Now)).Token;

    public bool VerifyGrant(string prefix, string token, DateTimeOffset? at = null) =>
        Run<GrantVerified>(new VerifyGrant(prefix, new Secret(token), at ?? Now)).Valid;

    public GrantInspected InspectGrant(string prefix, string? token) =>
        Run<GrantInspected>(new InspectGrant(prefix, token is null ? null : new Secret(token)));

    public IReadOnlyList<GrantSummary> Grants() => Run<GrantsListed>(new ListGrants()).Entries;

    public bool DeleteGrant(string prefix) => Run<GrantDeleted>(new DeleteGrant(prefix)).Existed;

    public static JsValue EmptyMeta => JsJson.Parse("{}"u8);

    public static JsValue MetaOf(string json) => JsJson.Parse(System.Text.Encoding.UTF8.GetBytes(json));

    public byte[] DataKey()
    {
        var kek = Convert.FromBase64String(KeyFile.Read(Home.Paths.KeyPath).KeyBase64.Reveal());
        using var raw = RawDb.Open(DbPath);
        var wrapped = (byte[])RawDb.Scalar(raw, "SELECT wrapped_data_key FROM crypto_meta WHERE id = 1")!;
        return DataKeyWrap.Unwrap(kek, wrapped);
    }

    public int FormatVersion()
    {
        using var raw = RawDb.Open(DbPath);
        return (int)RawDb.Count(raw, "SELECT format_version FROM crypto_meta WHERE id = 1");
    }

    public void Dispose()
    {
        Interpreter.Dispose();
        Daemon?.Dispose();
        if (_ownsHome)
            Home.Dispose();
    }

    private sealed class Poster(List<IDaemonMessage> sink) : IMessagePoster
    {
        public void Post(IDaemonMessage message) => sink.Add(message);
    }
}
