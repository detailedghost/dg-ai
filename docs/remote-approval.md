# Remote approval: pin a device

Remote approval lets you answer a site question from a second device, such as your phone. A passkey signs a request that the dg extension made. The extension checks the signature against a key that you pinned. This page covers the pin. You do it once for each browser profile.

The approval page is `https://passkey.thundermane.io`. It stores nothing. It only connects your passkey with the extension in your own browser.

## Pin a device

1. Open the extension Options, then the Agents tab, then Remote approval.
2. Select `Add device`. The section shows an enroll link and its end time. The link works for 10 minutes.
3. Open the link on your phone.
4. Make a new passkey, or sign with a passkey that you already have (see below). A new passkey is named `dg approval` plus the local date and time, for example `dg approval 2026-12-23 14:05 K7QF` (the last four characters are random). The page tells you the name after it makes the passkey. Pick that name in the passkey list of your phone when you approve. The name stays in the passkey on your phone. The page does not send it anywhere.
5. The page shows a device card, a fingerprint and a pin token. Copy the pin token.
6. Paste the pin token into `Paste the pin token` in Options and select `Check token`.
7. Options shows a fingerprint. Compare it with the fingerprint on your phone. If both match, select `Pin this device`.

The extension pins nothing until you select `Pin this device`. Five failed checks end the enroll link. Select `Add device` again for a new link.

## A second computer

Each browser profile has its own pin. To pin the same passkey in a second browser:

1. Save the device card from the first computer. Select `Copy device card` in Options, or use the card that the page showed you.
2. In the second browser, select `Add device` and open the link on your phone.
3. Choose the existing passkey, paste the saved card and sign one time.
4. Paste the new pin token in Options and compare the fingerprint, as above.

No new passkey exists after this. Both browsers hold the same public key. The device card is not a secret.

## A lost card

Make a new passkey. Remove the pinned device in Options, select `Add device` and use `New passkey` on the page. A pin of an older passkey does not work with the new one.

## Which passkey store to use

Use the passkey store of your phone. A passkey of another site does not work here, because a passkey is tied to its site.

A password manager is fine only when no program on this computer can unlock that account. Do not save the passkey in a password manager that this computer can unlock. An agent on this computer could then approve its own requests. dg uses its own limited account for its password providers. That account is not a place for this passkey. `bw` on this computer counts as a program that unlocks the account.

## What the pin proves

The signature proves that the holder of the key answered the challenge of this extension. It does not prove that a passkey made the token. A program that holds a software key can make a token in the right format.

Two checks stop a changed token. You compare the fingerprint on your phone with the fingerprint in Options. The extension also accepts the pin messages only from its own Options page.

A process of the same user can change the clipboard. Compare the fingerprint every time. Do not skip it.

## Life of the pin

- Each browser profile has its own pin.
- An update of the extension keeps the pin.
- An uninstall, or a clear of the extension data, removes the pin. Pin again with the saved card and one signature.
- The pin lives in the extension database `dg-remote-approval`. It is not in `storage.local`, `storage.sync` or `storage.session`. The open enroll link and the checked key live in `storage.session` until you pin or the link ends.
- The fingerprint shows only in Options and on the approval page. No relay reply and no CLI output holds it.
