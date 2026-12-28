using Dg.Core.Credentials;
using Dg.Core.Json;
using Dg.Daemon.Crypto;
using Dg.Daemon.DgDb;
using Dg.Daemon.Store;
using Dg.Daemon.Tests.DgDb;

namespace Dg.Daemon.Tests.Rig;

internal sealed class CredentialsRig : IDisposable
{
    private readonly bool _ownsHome;

    private CredentialsRig(StoreHome home, bool ownsHome, StoreRig? store, CredentialsOpened opened, ScriptedRandom random, ManualTimeProvider time, bool live = false)
    {
        Live = live;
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

    public bool Live { get; }

    public FakeAgeUnwrapper? Age { get; private init; }

    public string DbPath => Live ? Home.Paths.DgDbPath : Home.Paths.CredentialsDbPath;

    public string CredentialsTable => Live ? "cred_credentials" : "credentials";

    public string GrantsTable => Live ? "cred_grants" : "credential_grants";

    public static byte[] TestDek { get; } = Convert.FromHexString(AgeTestKit.Cred.Text("testOnlyDekHex"));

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

    /// <summary>A live home: dg.db with the cred tables and cred_live = 1, the fixture data key from an in-process age, and an identity file named by DG_AGE_IDENTITY.</summary>
    public static CredentialsRig OpenLive(
        StoreHome? home = null,
        ScriptedRandom? random = null,
        ManualTimeProvider? time = null,
        Func<StoreSeams, StoreSeams>? tweak = null
    )
    {
        var owned = home ?? new StoreHome();
        var script = random ?? ScriptedRandom.Counting();
        var clock = time ?? new ManualTimeProvider(TestStates.Epoch);
        var daemon = StoreRig.Open(owned, ScriptedRandom.Counting(), clock);
        try
        {
            if (!File.Exists(owned.Paths.DgDbPath))
                DgDbFile.MakeLive(owned.Paths.DgDbPath);
            var age = new FakeAgeUnwrapper(TestDek);
            var seams = LiveSeams(owned, script, clock, age);
            if (tweak is not null)
                seams = tweak(seams);
            var opened = CredentialsBootstrap.Open(owned.Paths, daemon.Opened.Meta, seams);
            return new CredentialsRig(owned, home is null, daemon, opened, script, clock, live: true) { Age = seams.Age as FakeAgeUnwrapper };
        }
        catch
        {
            daemon.Dispose();
            throw;
        }
    }

    public static StoreSeams LiveSeams(StoreHome home, ScriptedRandom random, TimeProvider time, IAgeUnwrapper age)
    {
        var identity = Path.Combine(home.Root, "age-identity.key");
        if (!File.Exists(identity))
        {
            File.WriteAllText(identity, AgeTestKit.IdentityLine() + "\n");
            if (!OperatingSystem.IsWindows())
                File.SetUnixFileMode(identity, UnixFileMode.UserRead | UnixFileMode.UserWrite);
        }
        var env = new Dictionary<string, string?>(home.Env) { [AgeIdentityReader.EnvVariable] = identity };
        return new StoreSeams(env)
        {
            Random = random,
            Time = time,
            Age = age,
            IdentityBackendFor = _ => throw new InvalidOperationException("the keychain must not be built when DG_AGE_IDENTITY is set"),
        };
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
        if (Live)
            return [.. TestDek];
        var kek = Convert.FromBase64String(KeyFile.Read(Home.Paths.KeyPath).KeyBase64.Reveal());
        using var raw = RawDb.Open(DbPath);
        var wrapped = (byte[])RawDb.Scalar(raw, "SELECT wrapped_data_key FROM crypto_meta WHERE id = 1")!;
        return DataKeyWrap.Unwrap(kek, wrapped);
    }

    public int FormatVersion()
    {
        if (Live)
            return 1;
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
