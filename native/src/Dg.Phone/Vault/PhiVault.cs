using System.Text;
using Dg.Phone.Receive;
using Dg.Phone.Store;

namespace Dg.Phone.Vault;

public sealed class PhiVault(string phoneRoot, VaultKeyCache keys, TimeProvider time) : IPhiVault
{
    private const string Busy = "another dg process is writing receive storage; try again";

    public bool Seal(PhoneDb db, Message message, StoredRow row, string handle, Func<string, bool> add)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(message);
        ArgumentNullException.ThrowIfNull(add);
        var plain = Encoding.UTF8.GetBytes(message.Text);
        var key = keys.Peek();
        return FileLock.WithSync(
            phoneRoot,
            VaultItems.WriteLockFile,
            Busy,
            () =>
            {
                if (ReceiveStorage.Full(phoneRoot, plain.Length + VaultNames.SealedOverheadBytes))
                    return add(PhiText.StorageFull(handle));
                if (key is null)
                    return add(PhiText.VaultUnavailable(handle));
                var sealedItem = VaultItems.SealReceived(
                    db,
                    phoneRoot,
                    key,
                    message.From,
                    handle,
                    plain,
                    row.Ext,
                    time.GetUtcNow().ToUnixTimeSeconds()
                );
                var inserted = add(sealedItem.Text);
                if (!inserted)
                    VaultItems.Delete(db, phoneRoot, sealedItem.Row.Id);
                return inserted;
            }
        );
    }
}
