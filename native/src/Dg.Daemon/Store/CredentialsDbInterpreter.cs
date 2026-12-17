using System.Buffers.Text;
using System.Security.Cryptography;
using System.Text;
using Dg.Core.Credentials;
using Dg.Core.Files;
using Dg.Core.Json;
using Dg.Core.Paths;
using Dg.Core.Redact;
using Dg.Daemon.Credentials;
using Dg.Daemon.Crypto;
using Dg.Daemon.Runtime;
using Dg.Daemon.State;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Store;

public sealed class CredentialsInterpreter : IEffectInterpreter, IDisposable
{
    private const string ValueDomain = "credentials.value";
    private const int TokenBytes = 32;
    private const UnixFileMode PrivateDir = UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute;
    private const UnixFileMode ReadExecute = UnixFileMode.UserRead | UnixFileMode.UserExecute;
    private static readonly TimeSpan GrantUseResolution = TimeSpan.FromHours(1);

    private static readonly byte[] UnknownGrantHash = Encoding.UTF8.GetBytes(new string('0', 64));

    private readonly CredentialsDb _db;
    private readonly CipherBox _box;
    private readonly string _aadScope;
    private readonly int _formatVersion;
    private readonly IRandomSource _random;
    private readonly DgPaths _paths;
    private readonly IReadOnlyDictionary<string, string?> _env;
    private bool _disposed;

    internal CredentialsInterpreter(
        CredentialsDb db,
        CipherBox box,
        string aadScope,
        int formatVersion,
        IRandomSource random,
        DgPaths paths,
        IReadOnlyDictionary<string, string?> env
    )
    {
        _db = db;
        _box = box;
        _aadScope = aadScope;
        _formatVersion = formatVersion;
        _random = random;
        _paths = paths;
        _env = env;
    }

    public bool Handles(IDaemonEffect effect) => effect is ICredentialsEffect or NoteSecret or RemoveExecCopy;

    public IDaemonMessage? Run(IDaemonEffect effect, IMessagePoster poster) =>
        effect switch
        {
            SetCredential set => Set(set),
            GetCredential get => new CredentialRead(get.Name, Read(get.Name)) { Ticket = get.Ticket },
            ListCredentials list => new CredentialsListed(List()) { Ticket = list.Ticket },
            DeleteCredential delete => new CredentialDeleted(_db.Delete(Name(delete.Name))) { Ticket = delete.Ticket },
            CreateGrant create => Grant(create),
            VerifyGrant verify => new GrantVerified(Verify(verify)) { Ticket = verify.Ticket },
            InspectGrant inspect => Inspect(inspect),
            InspectGrantFile inspect => InspectFile(inspect),
            ListGrants list => new GrantsListed(Grants()) { Ticket = list.Ticket },
            DeleteGrant delete => new GrantDeleted(_db.DeleteGrant(Prefix(delete.Prefix))) { Ticket = delete.Ticket },
            SignApproval sign => Sign(sign),
            VerifyApproval verify => new ApprovalVerified(VerifyMac(verify)) { Ticket = verify.Ticket },
            WriteGrantToken write => WriteToken(write),
            RemoveGrantToken remove => RemoveToken(remove),
            PrepareSealedExec prepare => Prepare(prepare),
            RemoveExecCopy remove => RemoveCopy(remove.Dir),
            NoteSecret note => Note(note.Value.Reveal()),
            _ => throw new InvalidOperationException($"the credentials interpreter does not run {effect.GetType().Name}"),
        };

    public void Dispose()
    {
        if (_disposed)
            return;
        _disposed = true;
        _box.Dispose();
        _db.Dispose();
    }

    private static string Name(string name) =>
        CredentialsFormat.ValidateName(name) is { IsOk: true } valid ? valid.Value : throw new ArgumentException(CredentialsFormat.ValidateName(name).Error);

    private static string Prefix(string prefix) =>
        CredentialsFormat.ValidateGrantPrefix(prefix) is { IsOk: true } valid ? valid.Value : throw new ArgumentException(CredentialsFormat.ValidateGrantPrefix(prefix).Error);

    private byte[] AadFor(string name) => Aad.Build(ValueDomain, _aadScope, name, _formatVersion);

    private CredentialsAcked Set(SetCredential set)
    {
        var name = Name(set.Name);
        Store(name, set.Value.Reveal(), set.Meta, set.At);
        return new CredentialsAcked(name) { Ticket = set.Ticket };
    }

    private void Store(string name, string value, JsValue meta, DateTimeOffset at)
    {
        if (!CredentialsFormat.IsValue(value))
            throw new ArgumentException($"credential value must be a non-empty string of at most {CredentialsFormat.MaxValueBytes} bytes");
        if (PwExtCredentialFormat.MetaError(meta) is { } metaError)
            throw new ArgumentException(metaError);
        SecretRegistry.Default.Note(value);
        var envelope = _box.EncryptRecord(value, AadFor(name));
        _db.Upsert(name, envelope, Encoding.UTF8.GetString(JsJson.Stringify(meta)), DaemonDb.Iso(at));
    }

    /// <summary>getCredential(name)?.value for the job launcher; it runs on the runtime thread.</summary>
    public string? ReadValue(string name) => Read(name)?.Value.Reveal();

    private CredentialRecord? Read(string requested)
    {
        var name = Name(requested);
        if (_db.Read(name) is not { } row)
            return null;
        var value = _box.DecryptText(row.Value.Ciphertext, row.Value.Nonce, row.Value.Tag, AadFor(name));
        return new CredentialRecord(new Secret(value), JsJson.Parse(Encoding.UTF8.GetBytes(row.MetaJson)), row.UpdatedAt);
    }

    private List<CredentialSummary> List()
    {
        var rows = _db.List();
        var entries = new List<CredentialSummary>(rows.Count);
        foreach (var row in rows)
            entries.Add(new CredentialSummary(row.Name, JsJson.Parse(Encoding.UTF8.GetBytes(row.MetaJson)), row.UpdatedAt));
        return entries;
    }

    private List<GrantSummary> Grants()
    {
        var rows = _db.ListGrants();
        var entries = new List<GrantSummary>(rows.Count);
        foreach (var row in rows)
            entries.Add(new GrantSummary(row.Prefix, row.CreatedAt, row.LastUsedAt));
        return entries;
    }

    private GrantCreated Grant(CreateGrant create)
    {
        var prefix = Prefix(create.Prefix);
        Span<byte> bytes = stackalloc byte[TokenBytes];
        _random.Fill(bytes);
        var token = Base64Url.EncodeToString(bytes);
        _db.UpsertGrant(prefix, Hash(token), DaemonDb.Iso(create.At));
        SecretRegistry.Default.Note(token);
        return new GrantCreated(prefix, new Secret(token)) { Ticket = create.Ticket };
    }

    private bool Verify(VerifyGrant verify)
    {
        if (CredentialsFormat.ValidateGrantPrefix(verify.Prefix) is not { IsOk: true } prefix)
            return false;
        var stored = _db.GrantHash(prefix.Value);
        var matches = Matches(stored, verify.Token.Reveal());
        if (stored is null || !matches)
            return false;
        _db.TouchGrant(prefix.Value, DaemonDb.Iso(verify.At), DaemonDb.Iso(verify.At - GrantUseResolution));
        return true;
    }

    private GrantInspected Inspect(InspectGrant inspect)
    {
        if (CredentialsFormat.ValidateGrantPrefix(inspect.Prefix) is not { IsOk: true } prefix)
            return new GrantInspected(false, false) { Ticket = inspect.Ticket };
        var stored = _db.GrantHash(prefix.Value);
        var matches = Matches(stored, inspect.Token?.Reveal() ?? "");
        return new GrantInspected(stored is not null, stored is not null && inspect.Token is not null && matches) { Ticket = inspect.Ticket };
    }

    private GrantFileInspected InspectFile(InspectGrantFile inspect)
    {
        string? token = null;
        try
        {
            if (CredentialsFormat.ValidateGrantPrefix(inspect.Prefix) is { IsOk: true } prefix)
                token = PrivateFile.ReadAllText(TokenPath(prefix.Value)).Trim();
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { }
        if (token is { Length: 0 })
            token = null;
        var inspected = Inspect(new InspectGrant(inspect.Prefix, token is null ? null : new Secret(token)));
        return new GrantFileInspected(inspected.Row, inspected.Valid, token is not null) { Ticket = inspect.Ticket };
    }

    private static bool Matches(string? stored, string token) =>
        CryptographicOperations.FixedTimeEquals(stored is null ? UnknownGrantHash : Encoding.UTF8.GetBytes(stored), Encoding.UTF8.GetBytes(Hash(token)));

    private static string Hash(string token) => Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(token)));

    private ApprovalSigned Sign(SignApproval sign)
    {
        var stored = Read(CredentialsFormat.ApprovalKeyCredential)?.Value.Reveal();
        if (stored is null)
        {
            Span<byte> bytes = stackalloc byte[ApprovalSigner.KeyBytes];
            _random.Fill(bytes);
            stored = Convert.ToHexStringLower(bytes);
            Store(CredentialsFormat.ApprovalKeyCredential, stored, JsJson.Parse("{}"u8), sign.At);
        }
        if (!ApprovalSigner.IsKey(stored))
            throw new InvalidOperationException("the stored plugin approval key is damaged");
        return new ApprovalSigned(new Secret(ApprovalSigner.Mac(Convert.FromHexString(stored), sign.Purpose, sign.Fields))) { Ticket = sign.Ticket };
    }

    private bool VerifyMac(VerifyApproval verify)
    {
        var stored = Read(CredentialsFormat.ApprovalKeyCredential)?.Value.Reveal();
        return stored is not null
            && ApprovalSigner.IsKey(stored)
            && ApprovalSigner.Verify(Convert.FromHexString(stored), verify.Purpose, verify.Fields, verify.Mac.Reveal());
    }

    private GrantTokenWritten WriteToken(WriteGrantToken write)
    {
        var prefix = Prefix(write.Prefix);
        var path = Dg.Daemon.Jobs.GrantTokenFile.Write(_paths.GrantsDir, prefix, write.Token);
        return new GrantTokenWritten(prefix, path) { Ticket = write.Ticket };
    }

    private GrantTokenRemoved RemoveToken(RemoveGrantToken remove)
    {
        var prefix = Prefix(remove.Prefix);
        try
        {
            File.Delete(TokenPath(prefix));
        }
        catch (DirectoryNotFoundException) { }
        return new GrantTokenRemoved(prefix) { Ticket = remove.Ticket };
    }

    private string TokenPath(string prefix) => Dg.Daemon.Jobs.GrantTokenFile.PathOf(_paths.GrantsDir, prefix);

    private ICredentialsResult Prepare(PrepareSealedExec prepare)
    {
        var verdict = ExecAllowlist.Check(
            new ExecAllowRequest(_paths.ExecAllowlistPath, prepare.Command, prepare.Cwd, prepare.Names) { DaemonPath = Own("PATH") ?? "" }
        );
        if (verdict is not Allowed allowed)
            return new SealedExecRefused(((Refused)verdict).Error) { Ticket = prepare.Ticket };
        string? dir = null;
        try
        {
            dir = Directory.CreateTempSubdirectory("dg-exec-").FullName;
            var bin = Path.Combine(dir, "bin");
            var tmp = Path.Combine(dir, "tmp");
            CreatePrivateDir(bin);
            CreatePrivateDir(tmp);
            var copy = Path.Combine(bin, Path.GetFileName(allowed.Path));
            WriteExecutable(copy, allowed.Bytes);
            return new SealedExecReady(dir, copy, Home(), SealedEnv(prepare.CallerEnv, tmp)) { Ticket = prepare.Ticket };
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            if (dir is not null)
                RemoveCopy(dir);
            return new SealedExecRefused($"Could not make a private copy of {allowed.Path} to run.") { Ticket = prepare.Ticket };
        }
    }

    private static void CreatePrivateDir(string path)
    {
        if (OperatingSystem.IsWindows())
            Directory.CreateDirectory(path);
        else
            Directory.CreateDirectory(path, PrivateDir);
    }

    private static void WriteExecutable(string path, byte[] bytes)
    {
        var options = new FileStreamOptions { Mode = FileMode.CreateNew, Access = FileAccess.Write, Share = FileShare.None };
        if (!OperatingSystem.IsWindows())
            options.UnixCreateMode = ReadExecute;
        using (var stream = new FileStream(path, options))
            stream.Write(bytes);
        if (!OperatingSystem.IsWindows())
            File.SetUnixFileMode(path, ReadExecute);
    }

    private List<KeyValuePair<string, string>> SealedEnv(IReadOnlyList<KeyValuePair<string, string>> caller, string tmp)
    {
        var env = new Dictionary<string, string>(ProcessEnvironment.Comparer);
        foreach (var (name, value) in caller)
        {
            if (IsSafeEnv(name))
                env[name] = value;
        }
        env["PATH"] = SealedPath();
        if (Own("HOME") is { } home)
            env["HOME"] = home;
        if (Own("XDG_CONFIG_HOME") is { } config)
            env["XDG_CONFIG_HOME"] = config;
        env["TMPDIR"] = tmp;
        return [.. env];
    }

    private string SealedPath()
    {
        if (OperatingSystem.IsWindows())
            return Own("PATH") ?? "";
        return OperatingSystem.IsMacOS() && !PosixAccess.IsWritable("/opt/homebrew/bin")
            ? "/usr/local/bin:/usr/bin:/bin:/opt/homebrew/bin"
            : "/usr/local/bin:/usr/bin:/bin";
    }

    private static bool IsSafeEnv(string name)
    {
        if (name is "LANG" or "LANGUAGE" or "TZ" or "TERM" or "COLORTERM" or "NO_COLOR" or "COLUMNS" or "LINES" or "USER" or "LOGNAME")
            return true;
        if (!name.StartsWith("LC_", StringComparison.Ordinal) || name.Length == 3)
            return false;
        for (var i = 3; i < name.Length; i++)
        {
            if (name[i] is < 'A' or > 'Z')
                return false;
        }
        return true;
    }

    private string Home() => Own("HOME") is { Length: > 0 } home ? home : Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);

    private string? Own(string name) => ProcessEnvironment.Get(_env, name);

    private static IDaemonMessage? RemoveCopy(string dir)
    {
        try
        {
            Directory.Delete(dir, recursive: true);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { }
        return null;
    }

    private static IDaemonMessage? Note(string value)
    {
        SecretRegistry.Default.Note(value);
        return null;
    }
}
