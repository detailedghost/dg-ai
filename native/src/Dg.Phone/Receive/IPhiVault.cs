using Dg.Phone.Store;

namespace Dg.Phone.Receive;

public interface IPhiVault
{
    bool Seal(PhoneDb db, Message message, StoredRow row, string handle, Func<string, bool> add);
}

public sealed class UnavailablePhiVault : IPhiVault
{
    public static UnavailablePhiVault Instance { get; } = new();

    private UnavailablePhiVault() { }

    public bool Seal(
        PhoneDb db,
        Message message,
        StoredRow row,
        string handle,
        Func<string, bool> add
    ) => add(PhiText.VaultUnavailable(handle));
}

public static class PhiText
{
    public const string NotStored = "[PHI: not stored]";
    public const string UnknownSenderHandle = "unknown";
    public const int MaxVaultBytes = 5 * 1024 * 1024;

    public static string VaultUnavailable(string handle) =>
        $"[PHI: vault unavailable from +{handle}]";

    public static string StorageFull(string handle) => $"[PHI: storage full from +{handle}]";
}
