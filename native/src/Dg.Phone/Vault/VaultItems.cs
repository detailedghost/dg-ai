using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using Dg.Phone.Files;
using Dg.Phone.Store;

namespace Dg.Phone.Vault;

public sealed record SealedItem(VaultItemRow Row, string Text);

public static partial class VaultItems
{
    public const string WriteLockFile = "vault-write.lock";

    private const int ReceivedNameTries = 16;

    [GeneratedRegex(@"^[a-z0-9][a-z0-9._-]{0,63}\z")]
    private static partial Regex NamePattern();

    public static bool IsName(string name) =>
        NamePattern().IsMatch(name.ToLowerInvariant()) && !name.Contains("..", StringComparison.Ordinal);

    public static string Placeholder(string name, string? handle = null) =>
        handle is null ? $"[PHI: vault item {name}]" : $"[PHI: vault item {name} from +{handle}]";

    public static string ReceivedName(
        string? handle,
        long at,
        Func<string, bool> taken,
        Func<int, byte[]>? random = null,
        TimeZoneInfo? zone = null
    )
    {
        random ??= RandomNumberGenerator.GetBytes;
        for (var i = 0; i < ReceivedNameTries; i++)
        {
            var suffix = Convert.ToHexStringLower(random(2));
            var name = $"{handle ?? Receive.PhiText.UnknownSenderHandle}-{KeyPeriods.LocalMinute(at, zone)}-{suffix}";
            if (!taken(name))
                return name;
        }
        throw new IOException("could not pick a free vault name");
    }

    public static VaultItemRow Store(
        PhoneDb db,
        string root,
        string name,
        string sender,
        byte[] plain,
        PeriodKey key,
        string? ext,
        long now,
        Func<int, byte[]>? random = null
    )
    {
        ArgumentNullException.ThrowIfNull(db);
        random ??= RandomNumberGenerator.GetBytes;
        if (!IsName(name))
            throw new ArgumentException($"vault name \"{name}\" is not valid", nameof(name));
        var lower = name.ToLowerInvariant();
        if (db.VaultNameTaken(lower))
            throw new IOException($"vault item {lower} exists");
        var row = new VaultItemRow(
            Convert.ToHexStringLower(random(16)),
            lower,
            sender,
            TypeOf(plain),
            plain.Length,
            key.Period,
            now,
            now + PhoneDb.PhiTtlSeconds,
            ext
        );
        var nonce = random(VaultNames.NonceBytes);
        var sealedBytes = Seal(plain, key.Key, nonce, row);
        PrivateFile.EnsureDir(Path.Join(root, PhoneDb.VaultDir));
        var path = Path.Join(root, PhoneDb.VaultDir, row.Id);
        PrivateFile.WriteAtomic(path, sealedBytes);
        if (!db.AddVaultItem(row))
        {
            File.Delete(path);
            throw new IOException($"vault item {lower} exists");
        }
        return row;
    }

    public static SealedItem SealReceived(
        PhoneDb db,
        string root,
        PeriodKey key,
        string sender,
        string handle,
        byte[] plain,
        string? ext,
        long now,
        Func<int, byte[]>? random = null,
        TimeZoneInfo? zone = null
    )
    {
        var name = ReceivedName(handle, now, db.VaultNameTaken, random, zone);
        var row = Store(db, root, name, sender, plain, key, ext, now, random);
        return new SealedItem(row, Placeholder(name, handle));
    }

    public static void Delete(PhoneDb db, string root, string id)
    {
        db.RemoveVaultItem(id);
        File.Delete(Path.Join(root, PhoneDb.VaultDir, id));
    }

    internal static byte[] Seal(byte[] plain, byte[] key, byte[] nonce, VaultItemRow row)
    {
        var aad = Encoding.UTF8.GetBytes($"{row.Id}\n{row.Sender}\n{row.ExpiresAt}");
        var output = new byte[VaultNames.NonceBytes + plain.Length + VaultNames.TagBytes];
        nonce.CopyTo(output, 0);
        using var gcm = new AesGcm(key, VaultNames.TagBytes);
        gcm.Encrypt(
            nonce,
            plain,
            output.AsSpan(VaultNames.NonceBytes, plain.Length),
            output.AsSpan(VaultNames.NonceBytes + plain.Length),
            aad
        );
        return output;
    }

    private static string TypeOf(byte[] plain)
    {
        if (ImageCodec.Sniff(plain) is { } image)
            return image;
        try
        {
            new UTF8Encoding(false, true).GetCharCount(plain);
            return "text/plain";
        }
        catch (ArgumentException)
        {
            return "application/octet-stream";
        }
    }
}
