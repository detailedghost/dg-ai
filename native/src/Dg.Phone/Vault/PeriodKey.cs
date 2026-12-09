namespace Dg.Phone.Vault;

public sealed record PeriodKey(string Period, byte[] Key);

public static class VaultNames
{
    public const string GrantPrefix = "phone-vault";
    public const int KeyBytes = 32;
    public const int NonceBytes = 12;
    public const int TagBytes = 16;
    public const int SealedOverheadBytes = NonceBytes + TagBytes;
    public const long KeyGraceSeconds = 48 * 60 * 60;

    public static string KeyName(string period) => $"{GrantPrefix}/{period.ToLowerInvariant()}";
}
