using System.Security.Cryptography;
using System.Text;
using Dg.Core.Credentials;
using Dg.Core.Json;
using Dg.Daemon.DgDb;
using Db = Dg.Daemon.DgDb.DgDb;

namespace Dg.Daemon.Tests.DgDb;

public sealed class DekUnwrapTests : IDisposable
{
    private static readonly JsValue Age = AgeTestKit.Identity.At("age");

    private readonly string _root = Directory.CreateTempSubdirectory("dg-dek-unwrap-").FullName;
    private readonly Secret _identity = new(AgeTestKit.IdentityLine());
    private readonly byte[] _wrapped = [0x61, 0x67, 0x65, 0x2d, 0x00, 0x01, 0x02, 0xfe, 0xff];

    private string DbPath => Path.Combine(_root, "state", "dg.db");

    public void Dispose()
    {
        Microsoft.Data.Sqlite.SqliteConnection.ClearAllPools();
        Directory.Delete(_root, recursive: true);
    }

    private static string ExpectedId(byte[] dek) =>
        Convert.ToHexStringLower(HMACSHA256.HashData("dg-dek-id-v1"u8, dek))[..16];

    private Db OpenDb(string? wrappedHex, string? id)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(DbPath)!);
        using (var raw = RawDb.Create(DbPath))
        {
            foreach (var row in AgeTestKit.Core.List("master"))
                RawDb.Run(raw, row.Text("sql"));
            RawDb.Run(raw, "INSERT INTO schema_migrations (domain, version, updated_at) VALUES ('core', 1, 0)");
            if (wrappedHex is not null)
                RawDb.Run(raw, $"INSERT INTO core_meta (key, value) VALUES ('dek_wrapped', x'{wrappedHex}')");
            if (id is not null)
                RawDb.Run(raw, $"INSERT INTO core_meta (key, value) VALUES ('dek_id', '{id}')");
        }
        return Assert.IsType<DgDbOpened>(Db.Open(DbPath, [])).Db;
    }

    [Fact]
    public void Unwrap_DgDbWithAWrappedKey_ReturnsThe32BytesWhoseKeyIdIsTheStoredId()
    {
        var dekBytes = Encoding.ASCII.GetBytes(AgeTestKit.FakeDek);
        var unwrapper = new FakeAgeUnwrapper(dekBytes);
        using var db = OpenDb(Convert.ToHexString(_wrapped), ExpectedId(dekBytes));

        using var dek = new DekUnwrap(unwrapper).Unwrap(db, _identity);

        Assert.Equal(dekBytes, dek.Bytes.ToArray());
        Assert.Equal(Assert.IsType<DgDbText>(db.ReadMeta("dek_id")).Value, dek.KeyId);
        Assert.Equal(_wrapped, Assert.Single(unwrapper.Wrapped));
        Assert.Equal(_identity.Reveal(), Assert.Single(unwrapper.Identities));
    }

    [Fact]
    public void KeyId_FixtureRows_EqualTheIdsTheTypeScriptStoresWithTheSameKey()
    {
        foreach (var row in AgeTestKit.Identity.List("keyIds"))
            Assert.Equal(row.Text("id"), DekUnwrap.KeyId(Convert.FromHexString(row.Text("testOnlyDekHex"))));
    }

    [Theory]
    [InlineData(0)]
    [InlineData(31)]
    [InlineData(33)]
    [InlineData(5000)]
    public void Unwrap_UnwrapperAnswersAnotherLength_FailsWithTheFixtureTextAndZeroesTheBuffer(int length)
    {
        var unwrapper = new FakeAgeUnwrapper(Enumerable.Repeat((byte)7, length).ToArray());

        var thrown = Assert.Throws<AgeException>(() => new DekUnwrap(unwrapper).Unwrap(_wrapped, _identity));

        Assert.Equal(Age.Text("wrongLength"), thrown.Message);
        Assert.All(unwrapper.LastOutput!, value => Assert.Equal(0, value));
    }

    [Fact]
    public void Unwrap_UnwrapperRefuses_PassesItsTextOnAndReturnsNoBytes()
    {
        var unwrapper = new FakeAgeUnwrapper(failure: "age decrypt failed: the age identity does not match any recipient");

        var thrown = Assert.Throws<AgeException>(() => new DekUnwrap(unwrapper).Unwrap(_wrapped, _identity));

        Assert.Equal("age decrypt failed: the age identity does not match any recipient", thrown.Message);
        Assert.DoesNotContain(_identity.Reveal(), thrown.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void Unwrap_Success_ReturnsTheUnwrapperBufferAndDisposeZeroesIt()
    {
        var unwrapper = new FakeAgeUnwrapper(Enumerable.Repeat((byte)5, 32).ToArray());

        var dek = new DekUnwrap(unwrapper).Unwrap(_wrapped, _identity);
        Assert.Equal(Enumerable.Repeat((byte)5, 32), dek.Bytes.ToArray());
        dek.Dispose();

        Assert.All(unwrapper.LastOutput!, value => Assert.Equal(0, value));
        dek.Dispose();
    }

    [Fact]
    public void Unwrap_DgDbWithNoWrappedKey_FailsWithTheInstallTextAndTheUnwrapperDoesNotRun()
    {
        using var db = OpenDb(null, null);
        var unwrapper = new FakeAgeUnwrapper();

        var thrown = Assert.Throws<AgeException>(() => new DekUnwrap(unwrapper).Unwrap(db, _identity));

        Assert.Equal("dg.db holds no wrapped data key; run the install step first", thrown.Message);
        Assert.Empty(unwrapper.Identities);
    }

    [Fact]
    public void Unwrap_DgDbWrappedKeyStoredAsText_FailsWithTheNoWrappedKeyTextAndTheUnwrapperDoesNotRun()
    {
        Directory.CreateDirectory(Path.GetDirectoryName(DbPath)!);
        using (var raw = RawDb.Create(DbPath))
        {
            foreach (var row in AgeTestKit.Core.List("master"))
                RawDb.Run(raw, row.Text("sql"));
            RawDb.Run(raw, "INSERT INTO schema_migrations (domain, version, updated_at) VALUES ('core', 1, 0)");
            RawDb.Run(raw, "INSERT INTO core_meta (key, value) VALUES ('dek_wrapped', 'not a blob')");
        }
        using var db = Assert.IsType<DgDbOpened>(Db.Open(DbPath, [])).Db;
        var unwrapper = new FakeAgeUnwrapper();

        var thrown = Assert.Throws<AgeException>(() => new DekUnwrap(unwrapper).Unwrap(db, _identity));

        Assert.Equal(Age.Text("noWrappedKey"), thrown.Message);
        Assert.Empty(unwrapper.Identities);
    }

    [Fact]
    public void UnwrappedDek_ToString_ShowsNoKeyByte()
    {
        var buffer = Encoding.ASCII.GetBytes(AgeTestKit.FakeDek);
        using var dek = new UnwrappedDek(buffer);

        var text = dek.ToString();

        Assert.DoesNotContain("1234", text, StringComparison.Ordinal);
        Assert.DoesNotContain(Convert.ToHexStringLower(buffer), text, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain(Convert.ToBase64String(buffer), text, StringComparison.Ordinal);
    }

    [Fact]
    public void Unwrap_NullArguments_Throw()
    {
        var unwrap = new DekUnwrap(new FakeAgeUnwrapper(new byte[32]));

        Assert.Throws<ArgumentNullException>(() => unwrap.Unwrap(_wrapped, null!));
        Assert.Throws<ArgumentNullException>(() => unwrap.Unwrap((Db)null!, _identity));
        Assert.Throws<ArgumentNullException>(() => new DekUnwrap(null!));
    }

    [Fact]
    public void Source_ReadsNoProcessEnvironmentAndStartsNoProgram()
    {
        var source = string.Concat(
            Directory.GetFiles(RepoPaths.Combine("native", "src", "Dg.Daemon", "DgDb"), "*.cs").Select(File.ReadAllText)
        );

        Assert.DoesNotContain("GetEnvironmentVariable", source, StringComparison.Ordinal);
        Assert.DoesNotContain("Process.Start", source, StringComparison.Ordinal);
        Assert.DoesNotContain("System.Reflection", source, StringComparison.Ordinal);
    }
}
