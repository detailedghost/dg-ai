# Provider setup

Run commands through the compiled `dg` binary. Start a
daemon session with the installed companion binary:

```sh
dg agent start --open
```

`dg agent start` prints one line on stderr and nothing on stdout. The line is
`Paired <identity> (<id8>) with the browser extension.` or
`No browser extension is connected. Install it with: dg install`. The
extension pairs with the session on its own. Reload the Proton Mail tab after
it connects. `--open` opens the chat page through a one-time code and prints
no URL.

Keep the session id and pass `--session ID` when your command's working
directory differs from the registered session, or when several sessions exist.
`dg agent start --print-session-id` prints the session id on stdout.
`dg agent start --json` prints one object `{"sessionId","port","extensionLinked"}`
instead. No output carries the session token.
Gmail and Outlook use the daemon for encrypted configuration and OAuth storage;
both run locally. Proton runs locally through a pw-managed profile by default.
With `--ext`, Proton needs exactly one extension connected to that session, and the
gate line (run only the command after the colon) is `--ext only: dg require-extension inbox-cleanup || exit 1`. Install or
update all companion binaries with dg install when protocol versions differ.
Proton inbox operations require extension version 1.11.0 or newer.

## Profiles

Profile names select accounts with --account-profile NAME in workflow commands.
The separate --profile NAME workflow flag chooses a saved routing policy.

```sh
dg inbox profile set personal --provider gmail --client-id YOUR_DESKTOP_CLIENT_ID \
  --auth-mode browser --session SESSION_ID
dg inbox profile get personal --session SESSION_ID
dg inbox profile list --session SESSION_ID
```

Use --json JSON or --file PATH for a complete validated profile. Useful settings
include clientId, authMode, redirectUri, scopes, pageSize, and environment-variable
references clientSecretEnv/accessTokenEnv/refreshTokenEnv. Outlook also supports
tenantId, authority, and loginHint. Inline token/secret fields are refused. Profile
get/list output is model-readable JSON; account addresses are redacted. OAuth
cache data has no public CLI command and never belongs in a config file or memory.

State defaults to ${DG_HOME:-~/.dg}/inbox/config and
${DG_HOME:-~/.dg}/inbox/workspaces/PROVIDER/PROFILE. --config and --dir override
local policy/artifact paths. Authentication material remains in the encrypted
daemon database. Explicit --data-path fixture commands bypass live services.

## Proton Mail

By default Proton runs through a pw profile under `DG_HOME/inbox/proton-profile`.
`dg inbox proton sign-in` first checks the saved session headless and finishes
with no window when the profile is still signed in, so it can run without the
human after an exit 4. Otherwise it opens the profile on Proton Mail so the
human can sign in, then closes it; ask the human before the first sign-in on a
new profile. If the human closes the tab, it opens Proton Mail again; if
they close the window, it checks the session headless before it gives up. On WSL it uses the
Windows browser through pw, keeps the profile on the Windows side, and never
opens a headed browser inside WSL. Cookies stay in that profile, and the agent never runs pw commands on the
`inbox-proton` session or reads the profile directory. Sign-in and headless runs
pass the same pw placement arguments, so they share one profile. On WSL that
profile is pw's Windows-side profile for the `inbox-proton` session, while the
sign-in marker stays under `DG_HOME/inbox`. If the Windows profile is cleared,
delete the marker or run sign-in again. The pw profile holds one Proton account:
a profile `accountHint` that does not match the open `/u/N` path stops the run
with `account-mismatch`. Other inbox commands run the profile headless and exit 4 with the
sign-in command when it is signed out. Each headless launch starts without
Proton's short-lived AUTH cookie, so the page refreshes its session from the
saved refresh cookie on its own. Inbox commands wait for an authenticated API
response, ride out a pass through `account.proton.me` while the session resumes,
and reload and retry once when an operation gets a 401 or loses the mail tab.
They exit 4 only when the page stays signed out for the whole wait, about 20
seconds, so a saved session needs no new human sign-in.
`dg doctor inbox` reads a marker file to report whether the profile is
signed in and never starts a browser. The rest of
this section describes the `--ext` path.

With `--ext`, sign in to HTTPS mail.proton.me or mail.protonmail.com, then reload the tab after
installing the extension so its MAIN observer sees real fetch/XHR API headers.
Keep that `mail.proton.me/u/N` tab open while cleaning mail. Do filter and
account settings in a separate tab. If the only mail tab navigates to
`account.proton.me`, the extension loses the page session; the next inbox call
says the mail tab navigated away instead of a generic sign-in error. `dg
inbox status` reports local message counts and, with `--session`, which check
failed: no extension peer on that session, no mail tab matching `/u/N`, or
missing `x-pm-uid`. A missing extension peer names the session and tells you to
start the session with `dg agent start` and install the extension with
`dg install` if none is connected. `dg inbox bootstrap-url
--session ID` prints a chat URL,
`http://127.0.0.1:<port>/chat#_chatcode=<code>`, with a one-time code. The URL works once, within 60 seconds. It never
carries the session token.

Chrome 116+ (MV3, MAIN world) and Firefox 128+ both run that observer. The
plugin's broader Firefox features may require a newer Firefox. Bootstrap
(`bootstrap.sh`, which runs `dg install`) stages the Chrome MV3 build at
`~/.dg/dg-ai-extension-chrome` (`minimum_chrome_version` 116). Use
`dg install firefox` for the Firefox build.

```sh
dg inbox profile set proton --provider protonmail --account-hint 0 \
  --session SESSION_ID
```

accountHint is the /u/ account index, such as 0 or 1, for Proton. It is an email
login hint for Gmail/Outlook. An optional --tab-id fixes a particular mail tab.
When several Proton mail tabs are open, accountHint selects the one whose path
is /u/N. That /u/N tab wins over /u/N/inbox and over a deeper page on the same
account. If more than one tab still matches, the error lists those tab ids and
/u/N paths. Several
extension peers on the same session require disconnecting all but one peer. A
selected account is checked again inside the page before execution.

The extension runs named fixed JavaScript operations. It retains observed
x-pm-uid/appversion/locale headers only in page memory, uses same-origin fetch
with cookies included, and returns bounded metadata through the daemon to stdout.
No raw message body, cookies, headers, arbitrary script source, or arbitrary
endpoint URL is returned to the model. Expired sessions give sign-in/reload
guidance. Folder-scoped message responses must include valid label IDs matching
the selected folder; otherwise the operation fails before returning messages.
Full Sieve policy is retained privately for reviewed consolidation.

## Gmail

Register a Google desktop OAuth client and enable the Gmail API. Browser login
uses a loopback callback, state validation, PKCE, and offline refresh tokens.
Default redirect: http://127.0.0.1:0/oauth2/callback. Default scopes cover Gmail
read-only, modify, and settings.basic operations; custom scopes must cover the
operations you use. Consumer/test Google apps may require test-user enrollment
or provider approval for sensitive/restricted scopes.

Use --client-secret-env ENV_NAME when your client configuration needs a secret.
Set that environment variable outside the CLI. For an externally supplied token,
use --auth-mode env --access-token-env ENV_NAME. Expired encrypted cached tokens
are refreshed automatically. A revoked cached refresh token is removed from
encrypted storage; browser mode starts a new login. Temporary refresh failures
and externally supplied credentials are preserved. Generic desktop clients do
not support Google's TV/device-code flow; choose browser login for this integration.

Set GOOGLE_BROWSER_OPEN_COMMAND or gmail.openBrowserCommand in your local
--config file to select a browser command. Commands are split into executable
arguments at whitespace, without shell expansion. Gmail always prints a login
URL to stderr with the account hint removed, so you can continue if the opener
does not show a browser. It keeps waiting for the loopback callback. Open the
URL in a browser that can reach that local callback.

Gmail scans one ID page at a time, fetches metadata with bounded concurrency,
and applies labels/read-state changes in batches. A move adds the destination
label and the reviewed workflow removes its original source label.

See Google's [native application OAuth documentation](https://developers.google.com/identity/protocols/oauth2/native-app)
and [message listing API](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/list).

## Outlook

Register a Microsoft Entra application, choose its supported account types, and
configure delegated Graph mail permissions. A public-client desktop app can use
browser or device-code login; a confidential client uses a registered loopback
redirect and a secret referenced through --client-secret-env.

```sh
dg inbox profile set work --provider outlook --client-id YOUR_CLIENT_ID \
  --tenant-id organizations --auth-mode device-code --session SESSION_ID
```

Choose organizations, consumers, common, or your explicit tenant ID. Authority
must be https://login.microsoftonline.com; redirects must use local HTTP
loopback. Default scopes are Mail.Read/User.Read, Mail.ReadWrite, and
MailboxSettings.Read. Broader administrative permission is not inferred.

MSAL reuses and refreshes encrypted cached tokens before interactive login.
Silent mode refuses missing cached accounts; account/profile configuration binds
the cache. Environment access tokens are supported through accessTokenEnv.
Graph nextLink paging remains on its trusted origin/path and refuses cycles.
Live Outlook batches preserve message IDs across moves, so reviewed read-state
changes still target the same messages.

Live Graph supports inventory, moves, read state, and folder relocation. Outlook
folder-tree/label/filter/route policy planning and apply commands currently use
an explicit loaded JSON dataset; they do not silently translate those policies
into live Graph writes. File-backed Outlook message move/read methods remain
read-only. Proton Sieve consolidation is Proton-specific.

See Microsoft's [MSAL caching documentation](https://learn.microsoft.com/en-us/entra/msal/javascript/node/caching)
and [token acquisition documentation](https://learn.microsoft.com/en-us/entra/msal/javascript/node/acquire-token-requests).

## Paging

Live providers skip overlapping message IDs and count unique messages toward
the requested limit. Pages stay fixed in size and are fetched only as needed.
Repeated cursors, a nonempty continuing page with no new IDs, or three
consecutive empty continuing pages stop the scan with a paging error.

## Verification

Automated tests use synthetic datasets and authenticated local relay fixtures.
Real-account OAuth consent, extension permissions, and live mailbox mutations
still require validation in the user's chosen provider/browser environment.
