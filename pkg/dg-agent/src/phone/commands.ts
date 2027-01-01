import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { describeError, DgCliError } from "@dg/common";
import { withTimeout } from "@dg/common/async";
import {
	type AutostartDeps,
	defaultAutostartDeps,
	type DgPaths,
	ensurePrivateDir,
	formatAutostartState,
	installAutostart,
	isAlive,
	managedRestartCommands,
	readCappedStdin,
	readCappedStdinBytes,
	removeAutostart,
	resolveDgPaths,
	runArgv,
	writeFileAtomic,
	writeStdout,
} from "@dg/common/node";
import { assertNotBlocked } from "@dg/common/node/layout";
import type { Command } from "commander";
import { type AcceptOpts, resolveAcceptHandle, signingKeyForAccept } from "./accept-name";
import { decodeCard, encodeCard, isCardRelays, MAX_CARD_RELAYS, NO_EXPIRY, SECRET_BYTES } from "./card";
import { ACK_TAG, type ControlRumor, FIRST_OK_GRACE_MS, npubOf, PHI_TAG, type PhonePool, PRESENCE_KIND, type PublishReport, publish, RECEIPT_KIND, ring, shouldSaveOutgoing, subscribe, wrap, wrapTagged } from "./chat";
import {
	inboxLookupCache,
	createPhonePool,
	addOutdatedRelays,
	lookupInboxRelays,
	INBOX_RELAY_LOOKUP_MS,
	publishRelaySet,
	recipientRelaySet,
	resolvePublishConfirmMs,
	PUBLISH_CONFIRM_ENV,
} from "./delivery";
import { type ContactExtRow, type MessageRow, type NewMessage, OUTBOX_DIR, PHONE_SYSTEM_SENDER, PhoneDb, readClaim } from "./db";
import { IMAGE_TEXT, MAX_IMAGE_BYTES, prepareImage, type PreparedImage, storedFile } from "./image";
import { type FilterOpts, matchesFilter, type MessageFilter, readFilter, textBlock } from "./read-view";
import type { WormholeDeps } from "./wormhole";
import { defaultVaultClient, PHI_NOT_STORED_TEXT, type VaultClient, vaultPlaceholder } from "./vault";
import { defaultTerminal, type ExecOpts, phoneVaultAdd, phoneVaultExec, phoneVaultList, phoneVaultOpen, phoneVaultRm, readVaultForSend, type Terminal } from "./vault-commands";
import {
	defaultCrontab,
	type CrontabIO,
	ensureCronLine,
	ensureListener,
	installCrontabLine,
	type ListenerVerdict,
	openEnsureArgv,
	ownsEnsureProcess,
	shouldEnsureRestart,
} from "./ensure";
import { defaultKeyClients, ensureKey, type KeyDeps, ensureNumberKey, readFileKey } from "./keys";
import {
	defaultListenerArgv,
	defaultOnSignal,
	listenerArgvFor,
	defaultSchedule,
	holderVerdict,
	ignoreHangup,
	isOurListener,
	listenerDrift,
	listenerLogPath,
	readListenerPid,
	removeListenerPid,
	runListener,
	spawnDetachedListener,
	type ListenerPid,
} from "./listener";
import { acceptControl, applyReceipt, replayGuard } from "./presence";
import { legacyRoot, legacyRootPresent, linesAwaitConversion, readOnlyLegacyView } from "./migrate";
import { DG_AGENT_PACKAGE_VERSION } from "../version";
import { takeWatchCutoff, watchSkipIds } from "./watch";
import {
	behindHandles,
	EXT_TAG,
	FILE_MESSAGE_KIND,
	FROM_EXT_TAG,
	fanoutThread,
	formatBehind,
	MAX_THREAD_MEMBERS,
	type MemberReport,
	parseThreadHandle,
	selfCopyOk,
	senderLabel,
	threadLine,
	threadRoomId,
	threadSendKept,
	threadSendSucceeded,
	type ThreadRecipient,
} from "./thread";
import { parseOnMessageTimeoutSeconds, PHONE_SAFETY_REF, type CommandPushTarget } from "./push";
import { announceRoster, clearMachineContacts, discoveredAgents, setupSelfName, syncIdentities } from "./roster";
import { DEFAULT_INVITE_HOURS, type PhoneApi, registerPhoneGroup, WATCH_DEFAULT_FOR_S } from "./register";
import {
	addContact,
	insertNewContact,
	addInvite,
	addPhoneNotice,
	assertContactHandle,
	findContactByHandle,
	findContactByNpub,
	FALLBACK_SELF_NAME,
	isHandle,
	liveInvites,
	normalizeHandle,
	numberKeyId,
	type OnMessageConfig,
	pubkeyHex,
	readListener,
	readNumber,
	readRelays,
	readFilesOn,
	readPresenceOn,
	readRosterOn,
	writePresenceOn,
	writeRosterOn,
	gateFor,
	subscriptionRelays,
	readPublishConfirmSetting,
	removeContact,
	renameContact,
	clearListener,
	requireFreeHandle,
	resolvedSelfName,
	selfExtension,
	splitTarget,
	writeFilesOn,
	writeListener,
	writeNumber,
	writeRelays,
	latestPhoneNotice,
	listContacts,
	notePhoneDrift,
} from "./store";

export { defaultListenerArgv, type ExecOpts, phoneVaultAdd, phoneVaultExec, phoneVaultList, phoneVaultOpen, phoneVaultRm };

export type PhoneDeps = KeyDeps & {
	createPool: () => PhonePool & { close(relays: string[]): void };
	/** The returned promise, when there is one, rejects once stdout is closed. */
	write: (text: string) => unknown;
	writeErr?: (text: string) => void;
	printWaitMs?: number;
	readStdin: () => Promise<string | undefined>;
	now: () => number;
	/** Present on the real CLI so a writing command can restart a listener whose version or keys drifted. */
	kill?: (pid: number, signal: NodeJS.Signals) => void;
	spawnListener?: (argv: string[], logPath: string) => number;
	isOurListener?: (pid: number) => boolean;
	run?: (args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;
	uid?: number;
	sleep?: (ms: number) => Promise<void>;
	listenerArgv?: (extraArgs: string[]) => string[];
	wormhole?: WormholeDeps;
	/** Reads under the phone-vault grant; absent means the vault refuses. */
	vaultClient?: () => VaultClient;
	readStdinBytes?: (capBytes: number) => Promise<Buffer | undefined>;
	terminal?: Terminal;
	/** Where `DG_PHONE_AS` is read; absent reads nothing. */
	env?: Record<string, string | undefined>;
	/** Home directory for Claude, Codex, and Grok name files. Absent skips those trees. */
	homeDir?: string;
	/** dg session id, when the command was started with `--session`. */
	sessionId?: string;
};

export type RunDeps = PhoneDeps & {
	pid: number;
	schedule: Parameters<typeof runListener>[0]["schedule"];
	onSignal: Parameters<typeof runListener>[0]["onSignal"];
	onStartupSignal: Parameters<typeof runListener>[0]["onSignal"];
};

export type OpenCloseDeps = PhoneDeps &
	AutostartDeps & {
		which: (name: string) => string | undefined;
		/** The full argv a unit file or a detached spawn should run; production uses the stable
		 * runtime and lib links through `defaultListenerArgv`, tests fake it with a deterministic path. */
		listenerArgv: (extraArgs: string[]) => string[];
		spawnListener: (argv: string[], logPath: string) => number;
		kill: (pid: number, signal: NodeJS.Signals) => void;
		isOurListener: (pid: number) => boolean;
		sleep: (ms: number) => Promise<void>;
		isAlive?: (pid: number) => boolean;
		verdict?: (pid: number) => ListenerVerdict;
		crontab?: CrontabIO;
	};

const MAX_SEND_BYTES = 64 * 1024;

export type SayOpts = { image?: string; phi?: boolean; vault?: string; as?: string };
const STOP_WAIT_MS = 5000;

type ManagedKind = "systemd" | "launchd" | "task";

function isManagedKind(kind: string | undefined): kind is ManagedKind {
	return kind === "systemd" || kind === "launchd" || kind === "task";
}

/** Stops a listener this binary started when its version or keys no longer match the database.
 * Does nothing unless `kill` and `isOurListener` are injected, and never signals this process.
 * A managed restart runs only from a separate command. `phone listen` signals the other pid and
 * then subscribes itself, so it cannot restart the unit it is running under. */
async function restartStaleListener(deps: PhoneDeps, opts: { spawn: boolean }): Promise<void> {
	if (!deps.kill || !deps.isOurListener) return;
	const running = readListenerPid(deps.paths);
	if (!running || running.pid === process.pid || !deps.isOurListener(running.pid)) return;
	const drift = await listenerDrift(deps, running);
	if (!drift.restart) return;
	if (drift.token && drift.notice) notePhoneDrift(deps.db, drift.token, drift.notice, deps.now());
	const saved = readListener(deps.db);
	const kind = saved?.autostart?.kind;
	if (isManagedKind(kind) && deps.run && opts.spawn) {
		for (const argv of managedRestartCommands(kind, deps.uid ?? 0, "dg-phone")) await deps.run(argv);
		return;
	}
	deps.kill(running.pid, "SIGTERM");
	if (deps.sleep) {
		for (let waited = 0; readListenerPid(deps.paths)?.pid === running.pid && waited < STOP_WAIT_MS; waited += 100) {
			await deps.sleep(100);
		}
	}
	if (readListenerPid(deps.paths)?.pid === running.pid) {
		const message = `the phone listener (pid ${running.pid}) did not stop; left it running`;
		if (!opts.spawn) throw new DgCliError(message);
		const line = `phone: ${message}\n`;
		if (deps.writeErr) deps.writeErr(line);
		else process.stderr.write(line);
		return;
	}
	if (!opts.spawn || !deps.spawnListener || !deps.listenerArgv) return;
	deps.spawnListener(deps.listenerArgv(onMessageArgvFor(saved?.onMessage)), listenerLogPath(deps.paths));
}

/** Restarts a stale listener beside steps that already run, so a blocked or failed print does not stop the restart. */
async function finishWithRestart(deps: PhoneDeps, saved: boolean, steps: Promise<unknown>[]): Promise<void> {
	const done = await Promise.allSettled(saved ? [...steps, restartStaleListener(deps, { spawn: true })] : steps);
	const failed = done.find((step) => step.status === "rejected");
	if (failed) throw failed.reason;
}

/** The CLI entry point. `db` opens on first use, so a read-only command can look at `paths` without creating `phone.db`. */
function defaultDeps(session?: string): PhoneDeps {
	const paths = resolveDgPaths();
	let db: PhoneDb | undefined;
	return {
		paths,
		get db() {
			if (!db) db = PhoneDb.open(paths);
			return db;
		},
		...defaultKeyClients(paths, session),
		createPool: () => createPhonePool(),
		write: writeStdout,
		writeErr: (text) => {
			process.stderr.write(text);
		},
		readStdin: () => readCappedStdin(MAX_SEND_BYTES),
		readStdinBytes: readCappedStdinBytes,
		vaultClient: defaultVaultClient(paths),
		terminal: defaultTerminal(),
		env: process.env,
		homeDir: homedir(),
		sessionId: session,
		now: () => Math.floor(Date.now() / 1000),
		kill: (pid, signal) => process.kill(pid, signal),
		spawnListener: defaultSpawnListener,
		isOurListener,
		run: runArgv,
		uid: process.getuid?.() ?? 0,
		sleep: (ms) => Bun.sleep(ms),
		listenerArgv: (extraArgs) => listenerArgvFor(paths, extraArgs),
	};
}

/** Detached, `unref`'d, logging to `<phoneRoot>/listener.log`: the same shape phone-friend's `on` used. */
function defaultSpawnListener(argv: string[], logPath: string): number {
	return spawnDetachedListener(argv, logPath);
}

function defaultOpenCloseDeps(session?: string): OpenCloseDeps {
	const overrides: Omit<OpenCloseDeps, keyof PhoneDeps> & Partial<PhoneDeps> = {
		...defaultAutostartDeps(),
		which: (name) => Bun.which(name, { PATH: process.env.PATH ?? "" }) ?? undefined,
		listenerArgv: (extraArgs) => listenerArgvFor(resolveDgPaths(), extraArgs),
		spawnListener: defaultSpawnListener,
		kill: (pid, signal) => process.kill(pid, signal),
		isOurListener,
		sleep: (ms) => Bun.sleep(ms),
	};
	return Object.defineProperties(defaultDeps(session), Object.getOwnPropertyDescriptors(overrides)) as OpenCloseDeps;
}

function printJson(deps: PhoneDeps, value: unknown): unknown {
	return deps.write(`${JSON.stringify(value)}\n`);
}

/** A write that throws at once becomes a rejected promise, as a write that fails later. */
async function printResult(deps: PhoneDeps, value: unknown): Promise<void> {
	await printJson(deps, value);
}

const PRINT_WAIT_MS = 5_000;
const PRINT_FAILED = "the message was sent but its result could not be printed; do not send it again";

/** A failed print after a send is only a warning, so that no caller sends the message again. */
async function printSent(deps: PhoneDeps, value: unknown): Promise<void> {
	try {
		const printed = await withTimeout(printResult(deps, value).then(() => true), deps.printWaitMs ?? PRINT_WAIT_MS, () => false);
		if (!printed) throw new Error("the output did not drain");
	} catch {
		const line = `dg agent: ${PRINT_FAILED}\n`;
		if (deps.writeErr) deps.writeErr(line);
		else process.stderr.write(line);
	}
}

/** Waits a bounded time for a print whose side effect is already saved; a failed write still rejects. */
async function printBounded(deps: PhoneDeps, value: unknown, warning: string): Promise<void> {
	const printed = await withTimeout(printResult(deps, value).then(() => true), deps.printWaitMs ?? PRINT_WAIT_MS, () => false);
	if (printed) return;
	const line = `dg agent: ${warning}\n`;
	if (deps.writeErr) deps.writeErr(line);
	else process.stderr.write(line);
}

function confirmMsFor(deps: PhoneDeps): number {
	return resolvePublishConfirmMs(process.env[PUBLISH_CONFIRM_ENV], readPublishConfirmSetting(deps.db));
}

function relayFields(report: PublishReport): { relays_ok: string[]; relays_unconfirmed: string[]; relays_failed: { relay: string; reason: string }[] } {
	return { relays_ok: report.ok, relays_unconfirmed: report.unconfirmed, relays_failed: report.failed };
}

function rejectedSend(kind: "call" | "message", report: PublishReport): string {
	const lead = kind === "call" ? "no relay accepted the call" : "no relay accepted the message";
	if (report.failed.length === 0) return lead;
	return `${lead}: ${report.failed.map((failure) => `${failure.relay}: ${failure.reason}`).join("; ")}`;
}

/** Card relays, the recipient's kind 10050 relays, and our relays. A lookup miss still returns the other two. */
async function outgoingRelays(
	deps: PhoneDeps,
	pool: PhonePool,
	cardRelays: string[],
	npub: string,
	timeoutMs?: number,
): Promise<{ relays: string[]; queried: string[]; recipient: string[] }> {
	const own = readRelays(deps.db);
	const pubkey = pubkeyHex(npub);
	const queried = publishRelaySet({ inbox: [], card: cardRelays, own });
	const inbox = await lookupInboxRelays(
		pool,
		queried,
		pubkey,
		inboxLookupCache(deps.db, pubkey, deps.now),
		timeoutMs,
	);
	const relays = inbox.current ? publishRelaySet({ inbox: inbox.relays, card: cardRelays, own }) : addOutdatedRelays(queried, inbox.relays);
	// Relays the recipient reads: its current inbox list and its card. Only their OK may end a first-OK send early.
	const theirs = recipientRelaySet({ inbox: inbox.current ? inbox.relays : [], card: cardRelays });
	return { relays, queried, recipient: relays.filter((relay) => theirs.has(relay)) };
}

function closeRelayPool(pool: PhonePool & { close(relays: string[]): void }, relays: string[]): void {
	pool.close([...new Set(relays)]);
}

const MIGRATION_HINT = `${JSON.stringify({ migration_pending: true, next: "run phone open to migrate" })}\n`;

function warnMigrationPending(deps: PhoneDeps): void {
	if (deps.writeErr) deps.writeErr(MIGRATION_HINT);
	else process.stderr.write(MIGRATION_HINT);
}

function isoOf(epochSeconds: number): string {
	return new Date(epochSeconds * 1000).toISOString();
}

export async function phoneNumber(
	opts: { as?: string; rotate?: boolean; relay?: string[] },
	deps: PhoneDeps,
): Promise<void> {
	if (opts.as !== undefined) {
		assertContactHandle(opts.as);
		if (!isHandle(opts.as)) {
			throw new DgCliError(`--as must be 1-32 lowercase letters, digits, or dashes, got "${opts.as}"`);
		}
	}
	const { sk, mode } = await ensureNumberKey(deps);
	if (opts.relay?.length) {
		if (!isCardRelays(opts.relay)) throw new DgCliError(`--relay must be 1 to ${MAX_CARD_RELAYS} wss:// URLs`);
		writeRelays(deps.db, opts.relay);
	}
	const relays = readRelays(deps.db);
	const existing = readNumber(deps.db);
	await syncIdentities(deps);
	const as = setupSelfName(opts.as, existing?.as, discoveredAgents(deps));
	const rotated = Boolean(opts.rotate);
	const secret = rotated || !existing ? randomBytes(SECRET_BYTES).toString("hex") : existing.secret;
	const rotatedAt = rotated ? deps.now() : existing?.rotatedAt;
	writeNumber(deps.db, { secret, as, ...(rotatedAt === undefined ? {} : { rotatedAt }) });
	await restartStaleListener(deps, { spawn: true });
	const card = encodeCard({ npub: npubOf(sk), relays, secret, exp: NO_EXPIRY, handle: as });
	const listener = readListenerPid(deps.paths);
	printJson(deps, {
		card,
		npub: npubOf(sk),
		as,
		relays,
		expires_at: null,
		open_invites: liveInvites(deps.db).map((invite) => ({
			handle: invite.name === undefined ? null : `+${invite.name}`,
			expires_at: isoOf(invite.expiresAt),
		})),
		rotated,
		key_store: mode,
		listener: listener ? { pid: listener.pid, since: listener.since } : null,
		safety: PHONE_SAFETY_REF,
	});
}

export async function phoneInvite(
	opts: { relay?: string[]; ttl?: string; as?: string; name?: string },
	deps: PhoneDeps,
): Promise<void> {
	const hours = opts.ttl === undefined ? DEFAULT_INVITE_HOURS : Number(opts.ttl);
	if (!Number.isFinite(hours) || hours <= 0) {
		throw new DgCliError(`ttl must be a positive number of hours, got "${opts.ttl}"`);
	}
	if (opts.as !== undefined) {
		assertContactHandle(opts.as);
		if (!isHandle(opts.as)) {
			throw new DgCliError(`--as must be 1-32 lowercase letters, digits, or dashes, got "${opts.as}"`);
		}
	}
	if (opts.name !== undefined) requireFreeHandle(deps.db, opts.name);
	const relays = opts.relay?.length ? opts.relay : readRelays(deps.db);
	if (!isCardRelays(relays)) throw new DgCliError(`--relay must be 1 to ${MAX_CARD_RELAYS} wss:// URLs`);
	const { sk } = await ensureNumberKey(deps);
	await syncIdentities(deps);
	const selfName = setupSelfName(opts.as, readNumber(deps.db)?.as, discoveredAgents(deps));
	const secret = randomBytes(SECRET_BYTES).toString("hex");
	const expiresAt = deps.now() + Math.round(hours * 3600);
	addInvite(deps.db, { secret, expiresAt, asName: selfName, name: opts.name, keyId: numberKeyId(deps.db), relays });
	const card = encodeCard({ npub: npubOf(sk), relays, secret, exp: expiresAt, handle: selfName });
	const printed = printBounded(deps, {
		card,
		expires_at: isoOf(expiresAt),
		as: selfName,
		handle: opts.name === undefined ? null : `+${opts.name}`,
		safety: PHONE_SAFETY_REF,
	}, "the invite was saved but its card could not be printed; run the command again");
	await finishWithRestart(deps, true, [printed]);
}

/** The call already left, so a failed local notice is only a warning. */
function noteAccepted(deps: PhoneDeps, handle: string): void {
	try {
		addPhoneNotice(deps.db, `accepted +${handle}`, deps.now());
	} catch (err) {
		process.stderr.write(`phone: could not save the notice "accepted +${handle}": ${describeError(err)}\n`);
	}
}

export async function phoneAccept(
	cardArg: string | undefined,
	textArg: string | undefined,
	deps: PhoneDeps,
	opts: AcceptOpts = {},
): Promise<void> {
	const pasted = cardArg === undefined || cardArg === "-" ? await deps.readStdin() : cardArg;
	if (!pasted) throw new DgCliError("no call card given");
	const card = decodeCard(pasted, deps.now());
	const { handle, existing } = resolveAcceptHandle(deps.db, card.handle, card.npub, opts.name);
	const { keyId, sk } = await signingKeyForAccept(deps, existing, opts.key);
	await syncIdentities(deps);
	const selfName = setupSelfName(undefined, readNumber(deps.db)?.as, discoveredAgents(deps));
	const words = textArg || "hello";
	if (!existing) {
		const inserted = insertNewContact(deps.db, {
			npub: card.npub,
			handle,
			relays: card.relays,
			keyId,
			addedAt: deps.now(),
			via: "accept",
		});
		if (!inserted) throw new DgCliError("another accept just saved this npub or handle; run the accept again");
	}
	const pool = deps.createPool();
	let relays = card.relays;
	let queried: string[] = [];
	try {
		const event = ring(words, sk, pubkeyHex(card.npub), card.secret, selfName);
		const outgoing = await outgoingRelays(deps, pool, card.relays, card.npub);
		relays = outgoing.relays;
		queried = outgoing.queried;
		const report = await publish(pool, relays, event, { confirmMs: confirmMsFor(deps) });
		if (!shouldSaveOutgoing(report)) {
			if (!existing) removeContact(deps.db, handle);
			throw new DgCliError(rejectedSend("call", report));
		}
		const saved = trySaveSent(deps, {
			id: event.id,
			direction: "out",
			ts: deps.now(),
			sender: npubOf(sk),
			contact: card.npub,
			text: words,
			call: 1,
		});
		const printed = printBounded(deps, { handle: `+${handle}`, npub: card.npub, id: event.id, ...relayFields(report) }, PRINT_FAILED);
		const keep = async () => {
			if (existing) addContact(deps.db, { ...existing, relays: card.relays });
			else if (saved) noteAccepted(deps, handle);
		};
		const share = async () => announceRoster(deps, card.npub).catch(() => undefined);
		await finishWithRestart(deps, saved, [printed, keep(), share()]);
		if (!saved) throw new DgCliError(SAVE_FAILED);
	} finally {
		closeRelayPool(pool, [...queried, ...relays]);
	}
}

export function phoneContacts(deps: PhoneDeps): void {
	if (!existsSync(PhoneDb.path(deps.paths))) {
		const view = readOnlyLegacyView(deps.paths);
		if (!view.migrationPending) return;
		warnMigrationPending(deps);
		for (const contact of view.contactRows) {
			printJson(deps, {
				handle: `+${contact.handle}`,
				npub: contact.npub,
				relays: contact.relays,
				key: contact.key,
				added_at: null,
				via: "legacy",
			});
		}
		return;
	}
	const notice = latestPhoneNotice(deps.db);
	for (const contact of listContacts(deps.db)) {
		const marker =
			notice === `accepted +${contact.handle}` ? "accepted" : notice === `new contact +${contact.handle}` ? "new" : undefined;
		printJson(deps, {
			handle: `+${contact.handle}`,
			npub: contact.npub,
			relays: contact.relays,
			key: contact.keyId,
			added_at: contact.addedAt,
			via: contact.via,
			last_seen: contact.lastSeen === undefined ? null : isoOf(contact.lastSeen),
			...(marker ? { marker } : {}),
			...(contact.runtime ? { runtime: contact.runtime } : {}),
			...(contact.originNpub ? { origin: originLabel(deps.db, contact.originNpub) } : {}),
			...extensionsField(deps.db.contactExts(contact.npub)),
		});
	}
}

function originLabel(db: PhoneDeps["db"], originNpub: string): string {
	const machine = findContactByNpub(db, originNpub);
	return machine ? `+${machine.handle}` : originNpub;
}

function extensionsField(rows: ContactExtRow[]): { extensions?: { ext: string; last_seen: string }[] } {
	return rows.length > 0 ? { extensions: rows.map((row) => ({ ext: row.ext, last_seen: isoOf(row.last_seen) })) } : {};
}

export function phoneContactsRename(oldHandleArg: string, newHandleArg: string, deps: PhoneDeps): void {
	const oldHandle = normalizeHandle(oldHandleArg);
	const renamed = renameContact(deps.db, oldHandle, normalizeHandle(newHandleArg));
	printJson(deps, { handle: `+${renamed.handle}`, renamed_from: `+${oldHandle}` });
}

export function phoneContactsRemove(handleArg: string, deps: PhoneDeps): void {
	const removed = removeContact(deps.db, normalizeHandle(handleArg));
	printJson(deps, { removed: `+${removed.handle}`, npub: removed.npub });
}

function selfNames(deps: PhoneDeps): Map<string, string> {
	const label = resolvedSelfName(deps.db);
	const names = new Map<string, string>();
	for (const id of deps.db.listKeyIds()) {
		const sk = readFileKey(deps.db, id);
		if (!sk) continue;
		names.set(npubOf(sk), label);
	}
	return names;
}

function extFields(row: Pick<MessageRow, "direction" | "ext" | "peer_ext">): { ext?: string; from_ext?: string } {
	return { ...(row.ext ? { ext: row.ext } : {}), ...(row.direction === "in" && row.peer_ext ? { from_ext: row.peer_ext } : {}) };
}

function storedRow(
	deps: PhoneDeps,
	row: MessageRow,
	self: Map<string, string>,
	fields: { direction: boolean; read: boolean; meta: boolean },
): Record<string, unknown> & { ts: number } {
	const file = fields.meta ? undefined : storedFile(row, deps.paths.phoneRoot);
	if (row.thread_id) {
		const thread = deps.db.getThread(row.thread_id);
		const threadHandle = thread?.handle ?? `#${row.thread_id.slice(0, 8)}`;
		const contact = findContactByNpub(deps.db, row.sender);
		const label = extHandle(senderLabel(row.sender, contact?.handle, self.get(row.sender) ?? (row.direction === "out" ? resolvedSelfName(deps.db) : undefined)), row.peer_ext);
		return {
			id: row.id,
			ts: row.ts,
			...(fields.direction ? { direction: row.direction } : {}),
			thread: threadHandle,
			handle: label,
			from: row.sender,
			...extFields(row),
			...(fields.meta ? {} : { text: row.text, line: threadLine(threadHandle, label, row.text) }),
			...(file ? { file } : {}),
			...(fields.read ? { read: row.read_at !== null } : {}),
			...(row.direction === "out" ? { delivered: row.delivered_at !== null } : {}),
			...(row.call ? { call: true } : {}),
			...(row.sender === PHONE_SYSTEM_SENDER ? { system: true } : {}),
		};
	}
	const contact = findContactByNpub(deps.db, row.contact);
	return {
		id: row.id,
		ts: row.ts,
		...(fields.direction ? { direction: row.direction } : {}),
		handle: contact ? extHandle(`+${contact.handle}`, row.peer_ext) : null,
		from: row.sender,
		...extFields(row),
		...(fields.meta ? {} : { text: row.text }),
		...(file ? { file } : {}),
		...(fields.read ? { read: row.read_at !== null } : {}),
		...(row.direction === "out" ? { delivered: row.delivered_at !== null } : {}),
		...(row.call ? { call: true } : {}),
		...(row.sender === PHONE_SYSTEM_SENDER ? { system: true } : {}),
	};
}

export function phoneThreadNew(
	handleArg: string,
	memberArgs: string[],
	opts: { subject?: string },
	deps: PhoneDeps,
): Promise<void> {
	return phoneThreadNewAt(handleArg, memberArgs, opts, deps);
}

async function phoneThreadNewAt(
	handleArg: string,
	memberArgs: string[],
	opts: { subject?: string },
	deps: PhoneDeps,
): Promise<void> {
	const handle = parseThreadHandle(handleArg);
	if (deps.db.getThreadByHandle(handle)) throw new DgCliError(`"${handle}" is already a group`);
	if (memberArgs.length === 0) throw new DgCliError("name at least one contact");
	if (memberArgs.length + 1 > MAX_THREAD_MEMBERS) {
		throw new DgCliError(`a group can have at most ${MAX_THREAD_MEMBERS} members`);
	}
	if (opts.subject !== undefined && opts.subject.trim() === "") throw new DgCliError("subject is empty");
	const subject = opts.subject ?? "";
	const members = memberArgs.map((arg) => {
		if (arg.startsWith("#")) throw new DgCliError(`a group member must be a contact, got "${arg}"`);
		const memberHandle = normalizeHandle(arg);
		const contact = findContactByHandle(deps.db, memberHandle);
		if (!contact) throw new DgCliError(`no contact +${memberHandle}`);
		return contact;
	});
	const seenNpubs = new Set<string>();
	for (const member of members) {
		if (seenNpubs.has(member.npub)) throw new DgCliError(`+${member.handle} is listed more than once`);
		seenNpubs.add(member.npub);
	}
	const keyId = members[0]?.keyId;
	if (keyId === undefined || members.some((member) => member.keyId !== keyId)) {
		throw new DgCliError("group members must share one key");
	}
	const loaded = await ensureKey(deps, keyId);
	const selfNpub = npubOf(loaded.sk);
	if (members.some((member) => member.npub === selfNpub)) throw new DgCliError("a group already includes you");
	const id = threadRoomId([selfNpub, ...members.map((member) => member.npub)]);
	if (deps.db.getThread(id)) throw new DgCliError(`a group with these members already exists: ${deps.db.getThread(id)?.handle}`);
	const createdAt = deps.now();
	deps.db.transaction(() => {
		deps.db.insertThread({ id, handle, subject, key_id: keyId, created_at: createdAt, via: "local" });
		deps.db.insertThreadMember(id, selfNpub);
		for (const member of members) deps.db.insertThreadMember(id, member.npub);
	});
	printJson(deps, {
		handle,
		id,
		subject,
		members: [`+${resolvedSelfName(deps.db)}`, ...members.map((member) => `+${member.handle}`)],
		key: keyId,
	});
}

export function phoneThreadList(deps: PhoneDeps): void {
	const self = selfNames(deps);
	for (const thread of deps.db.listThreads()) {
		const npubs = deps.db.listThreadMemberNpubs(thread.id);
		printJson(deps, {
			handle: thread.handle,
			id: thread.id,
			subject: thread.subject,
			key: thread.key_id,
			created_at: thread.created_at,
			via: thread.via,
			members: npubs.map((npub) => senderLabel(npub, findContactByNpub(deps.db, npub)?.handle, self.get(npub))),
		});
	}
}

export function phoneThreadShow(handleArg: string, deps: PhoneDeps): void {
	const handle = parseThreadHandle(handleArg);
	const thread = deps.db.getThreadByHandle(handle);
	if (!thread) throw new DgCliError(`no group ${handle}`);
	const self = selfNames(deps);
	printJson(deps, {
		handle: thread.handle,
		id: thread.id,
		subject: thread.subject,
		key: thread.key_id,
		created_at: thread.created_at,
		via: thread.via,
		members: deps.db.listThreadMemberNpubs(thread.id).map((npub) => {
			const mine = self.get(npub);
			return {
				npub,
				handle: senderLabel(npub, findContactByNpub(deps.db, npub)?.handle, mine),
				...(mine !== undefined ? { self: true } : {}),
			};
		}),
	});
}

/** Checks every `--image` gate in contract order, then strips and seals the file; undefined for a text say. */
function prepareImageSend(textArg: string | undefined, opts: SayOpts, deps: PhoneDeps): PreparedImage | undefined {
	if (opts.image === undefined) return undefined;
	if (!readFilesOn(deps.db)) throw new DgCliError("files are off; the human runs phone files on");
	if (textArg) throw new DgCliError("--image takes no text; send text with a second text command");
	const stat = statSync(opts.image, { throwIfNoEntry: false });
	if (!stat) throw new DgCliError(`no file at ${opts.image}`);
	if (!stat.isFile()) throw new DgCliError("not an image");
	if (stat.size > MAX_IMAGE_BYTES) throw new DgCliError("image is larger than 5 MiB");
	const bytes = readFileSync(opts.image);
	if (bytes.length > MAX_IMAGE_BYTES) throw new DgCliError("image is larger than 5 MiB");
	return prepareImage(bytes);
}

/** Writes the ciphertext and who may fetch it before any wrap goes out, so a fast receiver is not refused; returns the undo. */
function stageOutbox(deps: PhoneDeps, image: PreparedImage, keyId: string, recipients: readonly string[], phi: boolean): () => void {
	const dir = join(deps.paths.phoneRoot, OUTBOX_DIR);
	ensurePrivateDir(dir);
	const path = join(dir, image.x);
	writeFileAtomic(path, image.cipher, 0o600);
	deps.db.addOutbox(image.x, keyId, recipients, { phi });
	return () => {
		rmSync(path, { force: true });
		deps.db.removeOutbox(image.x);
	};
}

/** For a message that already left: a failed cleanup must not lose its report. These members never got the file key. */
function dropMissedRecipients(deps: PhoneDeps, x: string, members: readonly MemberReport[]): void {
	for (const member of members) {
		if (member.self || member.relays_ok.length > 0 || member.relays_unconfirmed.length > 0) continue;
		try {
			deps.db.removeOutboxRecipient(x, pubkeyHex(member.npub));
		} catch {}
	}
}

/** Where a send is addressed on the far machine and which agent here sent it. */
type Route = { ext?: string; fromExt?: string };

function routeTags(route: Route): string[][] {
	return [...(route.ext ? [[EXT_TAG, route.ext]] : []), ...(route.fromExt ? [[FROM_EXT_TAG, route.fromExt]] : [])];
}

function rumorTags(image: PreparedImage | undefined, phi: boolean, route: Route): string[][] {
	return [...(image?.tags ?? []), ...(phi ? [[PHI_TAG, "1"]] : []), ...routeTags(route)];
}

function extHandle(handle: string, ext: string | null | undefined): string {
	return ext ? `${handle}/${ext}` : handle;
}

async function readSayBody(textArg: string | undefined, deps: PhoneDeps): Promise<string> {
	const body = textArg === "-" ? (await deps.readStdin())?.replace(/\n$/, "") : textArg;
	if (!body) throw new DgCliError("message text is empty");
	return body;
}

/** What one send carries, and what its own row keeps: never PHI, only a placeholder for it. */
type Outgoing = { image?: PreparedImage; phi: boolean; vault?: string };

async function prepareOutgoing(textArg: string | undefined, opts: SayOpts, deps: PhoneDeps): Promise<Outgoing & { text?: string }> {
	if (opts.vault === undefined) return { image: prepareImageSend(textArg, opts, deps), phi: opts.phi === true };
	if (opts.image !== undefined) throw new DgCliError("--vault and --image cannot be used together");
	if (textArg !== undefined) throw new DgCliError("--vault takes no text");
	const item = await readVaultForSend(opts.vault, deps);
	if (item.kind === "text") {
		if (Buffer.byteLength(item.text) > MAX_SEND_BYTES) throw new DgCliError("vault item is over 64 KiB, too large to send as text");
		return { text: item.text, phi: true, vault: opts.vault };
	}
	if (!readFilesOn(deps.db)) throw new DgCliError("files are off; the human runs phone files on");
	return { image: prepareImage(item.plain), phi: true, vault: opts.vault };
}

const SAVE_FAILED = "the message was sent but could not be saved";

/** False when the insert added nothing and the database shows no row. The message already left, so the caller still reports it. */
function trySaveSent(deps: PhoneDeps, row: NewMessage): boolean {
	try {
		if (deps.db.addMessage(row)) return true;
	} catch {}
	try {
		return deps.db.getMessage(row.id) !== undefined;
	} catch {
		return false;
	}
}

function saveOutgoing(
	deps: PhoneDeps,
	row: { id: string; ts: number; sender: string; contact: string; text: string; thread_id?: string; ext?: string; peer_ext?: string },
	sent: Outgoing,
): boolean {
	const stored = sent.vault !== undefined
		? { text: vaultPlaceholder(sent.vault), file: null }
		: sent.image
			? { text: IMAGE_TEXT, file: JSON.stringify(sent.image.file) }
			: { text: sent.phi ? PHI_NOT_STORED_TEXT : row.text, file: null };
	return trySaveSent(deps, { ...row, direction: "out", call: 0, ...stored, phi: sent.phi });
}

export function phonePresence(state: string | undefined, deps: PhoneDeps): void {
	if (state !== undefined && state !== "on" && state !== "off") throw new DgCliError(`presence takes on or off, got "${state}"`);
	if (state !== undefined) writePresenceOn(deps.db, state === "on");
	printJson(deps, { presence: readPresenceOn(deps.db) ? "on" : "off" });
}

export function phoneFiles(state: string | undefined, deps: PhoneDeps): void {
	if (state !== undefined && state !== "on" && state !== "off") throw new DgCliError(`files takes on or off, got "${state}"`);
	if (state !== undefined) writeFilesOn(deps.db, state === "on");
	printJson(deps, { files: readFilesOn(deps.db) ? "on" : "off" });
}

export function phoneRoster(state: string | undefined, deps: PhoneDeps): void {
	if (state !== undefined && state !== "on" && state !== "off") throw new DgCliError(`roster takes on or off, got "${state}"`);
	if (state !== undefined) writeRosterOn(deps.db, state === "on");
	printJson(deps, { roster: readRosterOn(deps.db) ? "on" : "off" });
}

async function phoneSayThread(
	handleArg: string,
	textArg: string | undefined,
	deps: PhoneDeps,
	sent: Outgoing & { text?: string },
	fromExt: string | undefined,
): Promise<void> {
	const { image, phi } = sent;
	const handle = parseThreadHandle(handleArg);
	const thread = deps.db.getThreadByHandle(handle);
	if (!thread) throw new DgCliError(`no group ${handle}`);
	const body = image ? image.content : (sent.text ?? (await readSayBody(textArg, deps)));
	const loaded = await ensureKey(deps, thread.key_id);
	const selfNpub = npubOf(loaded.sk);
	const others = deps.db.listThreadMemberNpubs(thread.id).filter((npub) => npub !== selfNpub);
	const recipients: ThreadRecipient[] = [];
	for (const npub of others) {
		const contact = findContactByNpub(deps.db, npub);
		if (!contact) throw new DgCliError(`group member ${npub.slice(0, 16)} is not a contact`);
		recipients.push({ handle: `+${contact.handle}`, npub, pub: pubkeyHex(npub), self: false });
	}
	recipients.push({ handle: `+${resolvedSelfName(deps.db)}`, npub: selfNpub, pub: pubkeyHex(selfNpub), self: true });
	const peerPubs = recipients.filter((recipient) => !recipient.self).map((recipient) => recipient.pub);
	const unstage = image ? stageOutbox(deps, image, thread.key_id, peerPubs, phi) : undefined;
	const pool = deps.createPool();
	const relaysUsed: string[] = [];
	const recipientRelays = new Map<string, string[]>();
	const createdAt = deps.now();
	try {
		const delivered = await fanoutThread({
			sk: loaded.sk,
			text: body,
			kind: image ? FILE_MESSAGE_KIND : undefined,
			extraTags: rumorTags(image, phi, { fromExt }),
			createdAt,
			subject: thread.subject,
			fallbackSubject: handle.slice(1),
			recipients,
			relaysFor: async (recipient) => {
				const card = recipient.self ? readRelays(deps.db) : (findContactByNpub(deps.db, recipient.npub)?.relays ?? []);
				const outgoing = await outgoingRelays(deps, pool, card, recipient.npub);
				relaysUsed.push(...outgoing.queried, ...outgoing.relays);
				recipientRelays.set(recipient.npub, outgoing.recipient);
				return outgoing.relays;
			},
			publishTo: (relays, event, recipient) =>
				publish(pool, relays, event, {
					confirmMs: confirmMsFor(deps),
					firstOkGraceMs: FIRST_OK_GRACE_MS,
					firstOkFrom: recipientRelays.get(recipient.npub),
				}),
		}).catch((err: unknown) => {
			unstage?.();
			throw err;
		});
		const behind = behindHandles(delivered.members);
		const kept = threadSendKept(delivered.members);
		let saved = true;
		if (kept) {
			if (image) dropMissedRecipients(deps, image.x, delivered.members);
			saved = saveOutgoing(
				deps,
				{ id: delivered.rumorId, ts: createdAt, sender: selfNpub, contact: selfNpub, text: body, thread_id: thread.id, ...(fromExt ? { peer_ext: fromExt } : {}) },
				sent,
			);
		} else {
			unstage?.();
		}
		const payload = {
			handle,
			id: delivered.rumorId,
			members: delivered.members.map((member) => ({
				handle: member.handle,
				npub: member.npub,
				relays_ok: member.relays_ok,
				relays_unconfirmed: member.relays_unconfirmed,
				relays_failed: member.relays_failed,
			})),
			behind,
			self_ok: selfCopyOk(delivered.members),
			delivered: false,
		};
		if (!threadSendSucceeded(delivered.members)) {
			if (kept) await finishWithRestart(deps, saved, [printSent(deps, payload)]);
			if (!saved) process.stderr.write(`dg agent: ${SAVE_FAILED}\n`);
			throw new DgCliError(behind.length > 0 ? `members behind: ${behind.join(", ")}` : formatBehind(delivered.members));
		}
		await finishWithRestart(deps, saved, [printSent(deps, payload)]);
		if (!saved) throw new DgCliError(SAVE_FAILED);
	} finally {
		closeRelayPool(pool, relaysUsed);
	}
}

export async function phoneSay(handleArg: string, textArg: string | undefined, deps: PhoneDeps, opts: SayOpts = {}): Promise<void> {
	const { target, ext } = splitTarget(handleArg);
	const fromExt = selfExtension(opts.as, deps.env ?? {});
	const sent = await prepareOutgoing(textArg, opts, deps);
	const { image, phi } = sent;
	if (target.startsWith("#")) return phoneSayThread(target, textArg, deps, sent, fromExt);
	const handle = normalizeHandle(target);
	const contact = findContactByHandle(deps.db, handle);
	if (!contact) throw new DgCliError(`no contact +${handle}`);
	const body = image ? image.content : (sent.text ?? (await readSayBody(textArg, deps)));
	const sk = (await ensureKey(deps, contact.keyId)).sk;
	const contactPub = pubkeyHex(contact.npub);
	const tags = rumorTags(image, phi, { ext, fromExt });
	const event =
		tags.length > 0 ? wrapTagged({ kind: image ? FILE_MESSAGE_KIND : undefined, content: body, tags }, sk, contactPub) : wrap(body, sk, contactPub);
	const unstage = image ? stageOutbox(deps, image, contact.keyId, [contactPub], phi) : undefined;
	const pool = deps.createPool();
	let relays = contact.relays;
	let queried: string[] = [];
	try {
		let report: PublishReport;
		try {
			const outgoing = await outgoingRelays(deps, pool, contact.relays, contact.npub);
			relays = outgoing.relays;
			queried = outgoing.queried;
			report = await publish(pool, relays, event, { confirmMs: confirmMsFor(deps), firstOkGraceMs: FIRST_OK_GRACE_MS, firstOkFrom: outgoing.recipient });
			if (!shouldSaveOutgoing(report)) throw new DgCliError(rejectedSend("message", report));
		} catch (err) {
			unstage?.();
			throw err;
		}
		const saved = saveOutgoing(deps, { id: event.id, ts: deps.now(), sender: npubOf(sk), contact: contact.npub, text: body, ext: fromExt, peer_ext: ext }, sent);
		await finishWithRestart(deps, saved, [printSent(deps, { handle: extHandle(`+${handle}`, ext), id: event.id, ...relayFields(report), delivered: false })]);
		if (!saved) throw new DgCliError(SAVE_FAILED);
	} finally {
		closeRelayPool(pool, [...queried, ...relays]);
	}
}

const PING_DEFAULT_TIMEOUT_S = 30;
const PING_MAX_TIMEOUT_S = 600;
const PING_POLL_MS = 250;

type PingTarget = { npub: string; relays: string[] };

function pingTargets(handleArg: string, deps: PhoneDeps): { handle: string; keyId: string; targets: PingTarget[]; ext?: string } {
	const { target, ext } = splitTarget(handleArg);
	if (target.startsWith("#")) {
		const handle = parseThreadHandle(target);
		const thread = deps.db.getThreadByHandle(handle);
		if (!thread) throw new DgCliError(`no group ${handle}`);
		const targets = deps.db
			.listThreadMemberNpubs(thread.id)
			.map((npub) => findContactByNpub(deps.db, npub))
			.filter((contact) => contact !== undefined)
			.map((contact) => ({ npub: contact.npub, relays: contact.relays }));
		return { handle, keyId: thread.key_id, targets };
	}
	const handle = normalizeHandle(target);
	const contact = findContactByHandle(deps.db, handle);
	if (!contact) throw new DgCliError(`no contact +${handle}`);
	return { handle: extHandle(`+${handle}`, ext), keyId: contact.keyId, targets: [{ npub: contact.npub, relays: contact.relays }], ext };
}

function listenerServes(deps: PhoneDeps): boolean {
	return readListenerPid(deps.paths)?.version === DG_AGENT_PACKAGE_VERSION;
}

/** Sends a check to a contact or each thread member and waits for the first receipt; exit 1 when none comes in time. */
export async function phonePing(handleArg: string, opts: { timeout?: string }, deps: PhoneDeps): Promise<void> {
	const seconds = opts.timeout === undefined ? PING_DEFAULT_TIMEOUT_S : Number(opts.timeout);
	if (!Number.isFinite(seconds) || seconds < 1 || seconds > PING_MAX_TIMEOUT_S) {
		throw new DgCliError(`--timeout must be a number of seconds from 1 to ${PING_MAX_TIMEOUT_S}, got "${opts.timeout}"`);
	}
	const { handle, keyId, targets, ext } = pingTargets(handleArg, deps);
	const loaded = await ensureKey(deps, keyId);
	const key = { id: keyId, pub: pubkeyHex(npubOf(loaded.sk)), sk: loaded.sk };
	const selfNpub = npubOf(loaded.sk);
	const pool = deps.createPool();
	const relaysUsed: string[] = [];
	const sentAt = deps.now();
	const seen = replayGuard();
	const listenRelays = subscriptionRelays(deps.db);
	const gate = gateFor(deps.db);
	const own = listenerServes(deps)
		? undefined
		: subscribe(
				pool,
				listenRelays,
				[key],
				() => gate,
				{ cursor: sentAt, ids: [] },
				() => {},
				deps.now,
				{
					onControl: (control: ControlRumor) => {
						if (control.kind === RECEIPT_KIND && acceptControl(deps.db, seen, control, deps.now())) applyReceipt(deps.db, control, [key], deps.now());
					},
				},
			);
	if (own) relaysUsed.push(...listenRelays);
	const deadline = sentAt + seconds;
	const endMs = Date.now() + seconds * 1000;
	const remainingMs = () => Math.max(0, endMs - Date.now());
	const ids: string[] = [];
	let finished = false;
	let sent = false;
	try {
		void (async () => {
			for (const target of targets) {
				if (finished || remainingMs() === 0) return;
				const event = wrapTagged(
					{ kind: PRESENCE_KIND, content: "", tags: [[ACK_TAG, "1"], ["n", randomBytes(16).toString("hex")], ...routeTags({ ext })] },
					loaded.sk,
					pubkeyHex(target.npub),
				);
				deps.db.addPing({ id: event.id, contact: target.npub, sender: selfNpub, sent_at: sentAt });
				ids.push(event.id);
				const outgoing = await outgoingRelays(deps, pool, target.relays, target.npub, Math.min(INBOX_RELAY_LOOKUP_MS, remainingMs()));
				if (finished) return closeRelayPool(pool, outgoing.queried);
				relaysUsed.push(...outgoing.queried, ...outgoing.relays);
				await publish(pool, outgoing.relays, event, { confirmMs: Math.min(confirmMsFor(deps), remainingMs()), confirmById: false });
			}
		})()
			.catch(() => undefined)
			.finally(() => {
				sent = true;
			});
		const sleep = deps.sleep ?? ((ms: number) => Bun.sleep(ms));
		const inTime = (at: number | null | undefined): at is number => typeof at === "number" && at <= deadline;
		const busy = () => {
			printJson(deps, { handle, delivered: false, busy: true, after_s: Math.max(0, deps.now() - sentAt), line: "busy, try later" });
			process.exitCode = 1;
		};
		for (let waited = 0; ; waited += sent ? PING_POLL_MS : 0) {
			const rows = ids.map((id) => deps.db.pingRow(id));
			const delivered = rows.map((row) => row?.delivered_at).filter(inTime);
			if (delivered.length > 0) {
				const after = Math.max(0, Math.min(...delivered) - sentAt);
				printJson(deps, { handle, delivered: true, after_s: after, line: `delivered after ${after} s` });
				return;
			}
			if (rows.length === targets.length && rows.length > 0 && rows.every((row) => inTime(row?.busy_at))) return busy();
			if (waited >= seconds * 1000 || deps.now() > deadline || remainingMs() === 0) break;
			await sleep(PING_POLL_MS);
		}
		if (ids.some((id) => inTime(deps.db.pingRow(id)?.busy_at))) return busy();
		printJson(deps, { handle, delivered: false, after_s: seconds, line: `no answer after ${seconds} s` });
		process.exitCode = 1;
	} finally {
		finished = true;
		own?.close();
		closeRelayPool(pool, relaysUsed);
	}
}

/** One line naming how many unread rows wait for each agent, so the shared view never hides them silently. */
function waitingLine(deps: PhoneDeps, text = false): string | undefined {
	const waiting = deps.db.waitingByExtension();
	const names = Object.keys(waiting);
	if (names.length === 0) return;
	const total = names.reduce((sum, name) => sum + (waiting[name] ?? 0), 0);
	const counts = names.map((name) => `${name} ${waiting[name]}`).join(", ");
	const line = `${total} unread for other agents: ${counts}; read them with --as <ext>`;
	if (text) return `${line}\n`;
	return `${JSON.stringify({ waiting, line })}\n`;
}

export type InboxOpts = FilterOpts & { n?: string; handle?: string; meta?: boolean; as?: string; text?: boolean };

type Sender = { readonly handle: string; readonly ext?: string };

/** The contact handle and optional sender `/ext` that `--from` names. */
function parseSender(from: string): Sender {
	if (from.startsWith("#")) throw new DgCliError(`--from takes a contact, got "${from}"`);
	const { target, ext } = splitTarget(from);
	return { handle: normalizeHandle(target), ext };
}

function fromFilter(db: PhoneDb, { handle, ext }: Sender): Pick<MessageFilter, "sender" | "peerExt"> {
	const contact = findContactByHandle(db, handle);
	if (!contact) throw new DgCliError(`no contact +${handle}`);
	return { sender: contact.npub, ...(ext !== undefined ? { peerExt: ext } : {}) };
}

export function phoneInbox(opts: InboxOpts, deps: PhoneDeps): void {
	const ext = selfExtension(opts.as, deps.env ?? {});
	const view = { ext: ext ?? null };
	const limit = opts.n === undefined ? 50 : Number(opts.n);
	if (!Number.isInteger(limit) || limit <= 0) throw new DgCliError(`-n must be a positive integer, got "${opts.n}"`);
	const filter = readFilter(opts, deps.now());
	const sender = opts.from === undefined ? undefined : parseSender(opts.from);
	const print = (row: Record<string, unknown> & { ts: number }, peer?: string) => (opts.text === true ? deps.write(textBlock(row, peer)) : printJson(deps, row));
	if (!existsSync(PhoneDb.path(deps.paths))) {
		const view = readOnlyLegacyView(deps.paths);
		if (!view.migrationPending) return;
		warnMigrationPending(deps);
		let rows = view.messages.filter((row) => matchesFilter(row, filter));
		if (opts.handle !== undefined) {
			if (opts.handle.startsWith("#")) throw new DgCliError(`no group ${opts.handle}`);
			const handle = normalizeHandle(opts.handle);
			if (!view.contactRows.some((contact) => contact.handle === handle)) throw new DgCliError(`no contact +${handle}`);
			rows = rows.filter((row) => row.handle === `+${handle}`);
		}
		if (sender) {
			const npubs = new Set(view.contactRows.filter((row) => row.handle === sender.handle).map((row) => row.npub));
			if (npubs.size === 0) throw new DgCliError(`no contact +${sender.handle}`);
			rows = sender.ext === undefined ? rows.filter((row) => npubs.has(row.from)) : [];
		}
		for (const row of rows.slice(Math.max(0, rows.length - limit))) {
			print({
				id: row.id,
				ts: row.ts,
				direction: row.direction,
				handle: row.handle,
				from: row.from,
				...(opts.meta ? {} : { text: row.text }),
				read: row.read,
				...(row.call ? { call: true } : {}),
			});
		}
		return;
	}
	if (sender) Object.assign(filter, fromFilter(deps.db, sender));
	const self = selfNames(deps);
	const fields = { direction: true, read: true, meta: opts.meta === true };
	if (opts.handle?.startsWith("#")) {
		const handle = parseThreadHandle(opts.handle);
		const thread = deps.db.getThreadByHandle(handle);
		if (!thread) throw new DgCliError(`no group ${handle}`);
		for (const row of deps.db.recentMessages(limit, undefined, thread.id, view, filter)) print(storedRow(deps, row, self, fields), row.contact);
		return;
	}
	let contactNpub: string | undefined;
	if (opts.handle !== undefined) {
		const handle = normalizeHandle(splitTarget(opts.handle).target);
		const contact = findContactByHandle(deps.db, handle);
		if (!contact) throw new DgCliError(`no contact +${handle}`);
		contactNpub = contact.npub;
	}
	for (const row of deps.db.recentMessages(limit, contactNpub, undefined, view, filter)) print(storedRow(deps, row, self, fields), row.contact);
	const waiting = ext ? undefined : waitingLine(deps, opts.text === true);
	if (waiting) deps.write(waiting);
}

const STDOUT_CLOSED = "cannot write to stdout; messages not printed stay unread";

/** Waits a bounded time for one write, and fails when the reader closed the output or stopped draining it. */
async function writeDrained(deps: PhoneDeps, write: () => unknown): Promise<void> {
	try {
		const drained = await withTimeout(Promise.resolve(write()).then(() => true), deps.printWaitMs ?? PRINT_WAIT_MS, () => false);
		if (drained) return;
	} catch {
		throw new DgCliError(STDOUT_CLOSED);
	}
	throw new DgCliError(STDOUT_CLOSED);
}

/** Marks the rows read, then prints them; a failed write or a passed `outputEnd` gives back the marks of the rows that were not printed. */
async function emitUnread(
	deps: PhoneDeps,
	ext: string | undefined,
	skip?: ReadonlySet<string>,
	{ outputEnd = Number.POSITIVE_INFINITY, text = false }: { outputEnd?: number; text?: boolean } = {},
): Promise<{ printed: MessageRow[]; cut: boolean }> {
	const self = selfNames(deps);
	const claim = readClaim(deps.now());
	const rows = deps.db.takeUnreadFor(ext ?? null, skip, claim);
	let printed = 0;
	const giveBack = (cause: string): void => {
		const left = rows.slice(printed).map((row) => row.id);
		try {
			deps.db.releaseUnread(ext ?? null, left, claim);
		} catch (fault) {
			throw new DgCliError(`${cause}; ${left.length} not printed and could not be marked unread again: ${describeError(fault)}`);
		}
	};
	try {
		for (; printed < rows.length && performance.now() < outputEnd; printed += 1) {
			const row = storedRow(deps, rows[printed]!, self, { direction: text, read: false, meta: false });
			await writeDrained(deps, () => (text ? deps.write(textBlock(row, rows[printed]?.contact)) : printJson(deps, row)));
		}
	} catch (error) {
		giveBack(error instanceof DgCliError ? "cannot write to stdout" : describeError(error));
		throw error;
	}
	const cut = printed < rows.length;
	if (cut) giveBack("the output time ended");
	return { printed: rows.slice(0, printed), cut };
}

export async function phoneVoicemail(deps: PhoneDeps, opts: { as?: string; text?: boolean } = {}): Promise<void> {
	const ext = selfExtension(opts.as, deps.env ?? {});
	await restartStaleListener(deps, { spawn: true });
	await emitUnread(deps, ext, undefined, { text: opts.text === true });
	const waiting = ext ? undefined : waitingLine(deps, opts.text === true);
	if (waiting) await writeDrained(deps, () => deps.write(waiting));
}

/** Gap between cheap `watch` checks. Each tick reads SQLite's `data_version` and reads rows only when the listener committed. */
export const WATCH_TICK_MS = 250;
/** Lower and upper bounds of the gap between full `watch` reads, which run even when `data_version` did not change. The gap is jittered. */
export const WATCH_MIN_DELAY_MS = 2_000;
export const WATCH_MAX_DELAY_MS = 8_000;

export function watchDelayMs(random: () => number): number {
	const span = WATCH_MAX_DELAY_MS - WATCH_MIN_DELAY_MS;
	return WATCH_MIN_DELAY_MS + Math.floor(random() * (span + 1));
}

/** Prints unread voicemail until `for` seconds have passed. Every {@link WATCH_TICK_MS} it checks `data_version` and reads new rows
 * as soon as the listener commits; a full read also runs on a jittered gap and once more at the bound.
 * The backlog is printed unless `--new` is set, so a message that arrived between two checks is not skipped.
 * `--until-message` returns as soon as one check printed at least one row. */
export async function phoneWatch(
	opts: { for?: string; new?: boolean; as?: string; untilMessage?: boolean; text?: boolean },
	deps: PhoneDeps,
	random: () => number = Math.random,
): Promise<void> {
	const ext = selfExtension(opts.as, deps.env ?? {});
	const seconds = opts.for === undefined ? WATCH_DEFAULT_FOR_S : Number(opts.for);
	if (!Number.isFinite(seconds) || seconds <= 0) {
		throw new DgCliError(`--for must be a positive number of seconds, got "${opts.for}"`);
	}
	const handedOver = takeWatchCutoff(deps.env, deps.paths.phoneRoot);
	const skip =
		opts.new === true && handedOver
			? handedOver
			: watchSkipIds(
					deps.db.unreadFor(ext ?? null).map((row) => row.id),
					opts.new === true,
				);
	await restartStaleListener(deps, { spawn: true });
	// The bound counts time slept, not `deps.now()`: that clock is whole seconds, and re-reading it every
	// 250 ms tick would end the watch up to a second early. The wall clock still caps it, one second late at most,
	// so a suspended machine or slow reads cannot stretch the watch.
	const boundMs = seconds * 1000;
	const outputEnd = performance.now() + boundMs + (deps.printWaitMs ?? PRINT_WAIT_MS);
	const wallDeadline = deps.now() + Math.ceil(seconds) + 1;
	let sleptMs = 0;
	const sleep = deps.sleep ?? ((ms: number) => Bun.sleep(ms));
	let version = deps.db.dataVersion();
	let fullGapMs = watchDelayMs(random);
	let sinceFullMs = 0;
	let read = true;
	for (;;) {
		const remainingMs = Math.min(boundMs - sleptMs, (wallDeadline - deps.now()) * 1000);
		// A read-only check first, so a commit that stored no new row (a presence beat, a cache write) never takes the write lock.
		if ((read || remainingMs <= 0) && deps.db.unreadFor(ext ?? null).some((row) => !skip?.has(row.id))) {
			const { printed, cut } = await emitUnread(deps, ext, skip, { outputEnd, text: opts.text === true });
			// A local notice and a room row of another agent here print but do not count as the message being waited for.
			if (opts.untilMessage === true && printed.some((row) => row.direction === "in" && row.sender !== PHONE_SYSTEM_SENDER)) return;
			if (cut) return;
		}
		if (remainingMs <= 0) return;
		const waitMs = Math.min(WATCH_TICK_MS, remainingMs);
		await sleep(waitMs);
		sleptMs += waitMs;
		sinceFullMs += waitMs;
		const next = deps.db.dataVersion();
		read = next !== version || sinceFullMs >= fullGapMs;
		version = next;
		if (sinceFullMs >= fullGapMs) {
			sinceFullMs = 0;
			fullGapMs = watchDelayMs(random);
		}
	}
}

export async function phoneStatus(deps: PhoneDeps): Promise<void> {
	if (!existsSync(PhoneDb.path(deps.paths))) {
		const view = readOnlyLegacyView(deps.paths);
		printJson(deps, {
			as: view.as,
			contacts: view.contacts,
			pending_voicemail: view.pendingVoicemail,
			listener: view.listener
				? { ...view.listener, stale: true, reason: "listener binary version differs" }
				: null,
			hook: null,
			legacy_root_present: false,
			migration_pending: view.migrationPending,
			...(view.migrationPending ? { next: "run phone open to migrate" } : {}),
			autostart: null,
		});
		return;
	}
	const number = readNumber(deps.db);
	const record = readListenerPid(deps.paths);
	let notice = latestPhoneNotice(deps.db);
	let listener: { pid: number; since: number; stale: boolean; reason?: string } | null = null;
	let keysUnreadable = false;
	if (record) {
		const drift = await listenerDrift(deps, record);
		keysUnreadable = Boolean(drift.keysUnreadable);
		if (drift.notice && drift.token) {
			notePhoneDrift(deps.db, drift.token, drift.notice, deps.now());
			notice = latestPhoneNotice(deps.db);
		}
		listener = {
			pid: record.pid,
			since: record.since,
			stale: Boolean(drift.reason),
			...(drift.reason ? { reason: drift.reason } : {}),
		};
	}
	printJson(deps, {
		as: number?.as ?? FALLBACK_SELF_NAME,
		contacts: listContacts(deps.db).length,
		pending_voicemail:
			deps.db.unreadFor(null).filter((row) => row.sender !== PHONE_SYSTEM_SENDER).length +
			Object.values(deps.db.waitingByExtension()).reduce((sum, count) => sum + count, 0),
		listener,
		hook: record?.hook ? { kind: "command" as const, argv: record.hook.argv, timeout_s: record.hook.timeoutS } : null,
		legacy_root_present: legacyRootPresent(deps.paths),
		migration_pending: false,
		notice,
		...(keysUnreadable ? { keys_unreadable: true } : {}),
		autostart: formatAutostartState(readListener(deps.db)?.autostart),
		files: readFilesOn(deps.db) ? "on" : "off",
		presence: readPresenceOn(deps.db) ? "on" : "off",
		roster: readRosterOn(deps.db) ? "on" : "off",
	});
}

export async function phoneRun(opts: { onMessage?: string[]; onMessageTimeout?: string }, deps: RunDeps): Promise<void> {
	if (linesAwaitConversion(deps.paths)) throw new DgCliError("dg: phone-friend lines wait for conversion; run dg phone status");
	assertNotBlocked(deps.paths, "phone");
	await restartStaleListener(deps, { spawn: false });
	const timeoutSeconds = parseOnMessageTimeoutSeconds(opts.onMessageTimeout);
	const hook: CommandPushTarget | undefined = opts.onMessage?.length
		? { kind: "command", argv: opts.onMessage, timeoutMs: Math.round(timeoutSeconds * 1000) }
		: undefined;
	await runListener({ ...deps, hook });
}

function onMessageArgvFor(onMessage: OnMessageConfig | undefined): string[] {
	return onMessage ? ["--on-message", ...onMessage.argv, "--on-message-timeout", String(Math.round(onMessage.timeoutMs / 1000))] : [];
}

function onMessageFromPid(hook: ListenerPid["hook"]): OnMessageConfig | undefined {
	if (!hook) return undefined;
	return { argv: hook.argv, timeoutMs: hook.timeoutS * 1000 };
}

/** Resolves `--on-message`'s executable to an absolute path at `open` time: a systemd user unit
 * carries a minimal `PATH`, so the argv baked into it must not depend on a lookup at run time. */
function resolveOnMessageOpt(
	opts: { onMessage?: string[]; onMessageTimeout?: string },
	deps: Pick<OpenCloseDeps, "which">,
): OnMessageConfig | undefined {
	if (!opts.onMessage?.length) return undefined;
	const timeoutSeconds = parseOnMessageTimeoutSeconds(opts.onMessageTimeout);
	const [exe, ...rest] = opts.onMessage;
	const resolved = deps.which(exe);
	if (!resolved) throw new DgCliError(`--on-message: ${exe} not found on PATH`);
	return { argv: [resolved, ...rest], timeoutMs: Math.round(timeoutSeconds * 1000) };
}

function sameHook(running: { argv: string[]; timeoutS: number } | null | undefined, onMessage: OnMessageConfig | undefined): boolean {
	if (!running || !onMessage) return !running && !onMessage;
	return (
		running.timeoutS === Math.round(onMessage.timeoutMs / 1000) &&
		running.argv.length === onMessage.argv.length &&
		running.argv.every((value, index) => value === onMessage.argv[index])
	);
}

/** The pid file's listener, but only once `isOurListener` confirms it; clears a stale pid file otherwise. */
function liveListener(deps: OpenCloseDeps): ReturnType<typeof readListenerPid> {
	const running = readListenerPid(deps.paths);
	if (!running) return undefined;
	if (deps.isOurListener(running.pid)) return running;
	removeListenerPid(deps.paths);
	return undefined;
}

/** Sends SIGTERM, through `isOurListener`'s extra check against a reused pid, and waits for the
 * listener's own pid file to go away before returning; `open`/`close` both need the old listener
 * fully stopped before installing or reporting on the next one, so neither ever runs two at once. */
export async function stopRunningListener(
	deps: Pick<OpenCloseDeps, "isOurListener" | "kill" | "sleep"> & { paths: Pick<DgPaths, "phoneRoot"> },
	pid: number,
): Promise<void> {
	if (deps.isOurListener(pid)) deps.kill(pid, "SIGTERM");
	for (let waited = 0; readListenerPid(deps.paths)?.pid === pid && waited < STOP_WAIT_MS; waited += 100) {
		await deps.sleep(100);
	}
	if (readListenerPid(deps.paths)?.pid === pid) throw new DgCliError(`the phone listener (pid ${pid}) did not stop`);
}

async function phoneOpenEnsure(
	opts: { onMessage?: string[]; onMessageTimeout?: string; ensure?: boolean; printCron?: boolean; installCron?: boolean },
	deps: OpenCloseDeps,
): Promise<void> {
	const cron = opts.printCron || opts.installCron ? ensureCronLine(openEnsureArgv(deps.listenerArgv), deps.env.DG_HOME) : undefined;
	if (opts.installCron && cron) await installCrontabLine(cron, deps.crontab ?? defaultCrontab());
	if (!opts.ensure) {
		printJson(deps, { ...(cron ? { cron } : {}), ...(opts.installCron ? { cron_installed: true } : {}) });
		return;
	}
	const saved = readListener(deps.db);
	const onMessage = resolveOnMessageOpt(opts, deps) ?? saved?.onMessage;
	if (onMessage) writeListener(deps.db, { ...saved, onMessage });
	let restarted = false;
	const running = readListenerPid(deps.paths);
	if (running && deps.isOurListener(running.pid)) {
		const drift = await listenerDrift(deps, running);
		if (drift.restart && shouldEnsureRestart(DG_AGENT_PACKAGE_VERSION, running.version)) {
			restarted = true;
			if (drift.token && drift.notice) notePhoneDrift(deps.db, drift.token, drift.notice, deps.now());
			await stopRunningListener(deps, running.pid);
		}
	}
	const listenerArgv = deps.listenerArgv(onMessageArgvFor(onMessage));
	const ensured = await ensureListener({
		paths: deps.paths,
		now: deps.now,
		nowMs: () => Date.now(),
		sleep: deps.sleep,
		isAlive: deps.isAlive ?? isAlive,
		verdict: deps.verdict ?? ((pid) => holderVerdict(pid)),
		ownsProcess: (pid) => ownsEnsureProcess(pid, listenerArgv[0]),
		argv: listenerArgv,
		hook: onMessage ? { argv: onMessage.argv, timeoutS: Math.round(onMessage.timeoutMs / 1000) } : null,
		spawnListener: deps.spawnListener,
	});
	printJson(deps, {
		pid: ensured.pid,
		status: restarted && ensured.status === "started" ? "restarted" : ensured.status,
		autostart: "ensure",
		hook: onMessage ? "command" : null,
		...(cron ? { cron } : {}),
		...(opts.installCron ? { cron_installed: true } : {}),
	});
}

export async function phoneOpen(
	opts: { onMessage?: string[]; onMessageTimeout?: string; ensure?: boolean; printCron?: boolean; installCron?: boolean },
	deps: OpenCloseDeps,
): Promise<void> {
	if (opts.ensure || opts.printCron || opts.installCron) {
		await phoneOpenEnsure(opts, deps);
		return;
	}
	const saved = readListener(deps.db);
	const onMessage = resolveOnMessageOpt(opts, deps) ?? saved?.onMessage;

	const running = liveListener(deps);
	const drift = running ? await listenerDrift(deps, running) : undefined;
	// Migration records a listener before login autostart exists. Skip the reuse return in that
	// case so this open installs it, after stopping the detached process, and only one keeps running.
	if (running && running.adopted !== "legacy" && !drift?.restart && sameHook(running.hook, onMessage) && saved?.autostart) {
		if (onMessage) writeListener(deps.db, { ...saved, onMessage });
		printJson(deps, {
			pid: running.pid,
			status: "running",
			autostart: formatAutostartState(saved?.autostart) ?? "unavailable: not installed",
			hook: onMessage ? "command" : null,
		});
		return;
	}
	if (drift?.token && drift.notice) notePhoneDrift(deps.db, drift.token, drift.notice, deps.now());
	let stopped: ListenerPid | undefined;
	if (running) {
		await stopRunningListener(deps, running.pid);
		stopped = running;
	}

	const argv = deps.listenerArgv(onMessageArgvFor(onMessage));
	const status = running ? "restarted" : "started";
	const hookField = onMessage ? ("command" as const) : null;
	let started = false;
	try {
		if (onMessage) writeListener(deps.db, { ...saved, onMessage });
		const install = await installAutostart(deps, deps.paths, { name: "dg-phone", argv, dgHome: deps.env.DG_HOME, logPath: listenerLogPath(deps.paths) });
		started = install.ok;
		writeListener(deps.db, {
			onMessage,
			autostart: install.ok ? { kind: install.kind } : { kind: "unavailable", reason: install.reason },
		});
		if (install.ok) {
			printJson(deps, { pid: null, status, autostart: install.kind, hook: hookField });
			return;
		}
		const pid = deps.spawnListener(argv, listenerLogPath(deps.paths));
		started = true;
		printJson(deps, { pid, status, autostart: `unavailable: ${install.reason}`, hook: hookField });
	} catch (err) {
		// A new listener is already up, so a later bookkeeping error must not start a second one.
		if (stopped && !started) {
			if (saved) writeListener(deps.db, saved);
			else clearListener(deps.db);
			try {
				deps.spawnListener(deps.listenerArgv(onMessageArgvFor(onMessageFromPid(stopped.hook))), listenerLogPath(deps.paths));
			} catch {}
		}
		throw err;
	}
}

export async function phoneClose(deps: OpenCloseDeps, opts: { with?: string; clear?: boolean } = {}): Promise<void> {
	if (opts.with !== undefined || opts.clear) {
		if (opts.with === undefined || !opts.clear) {
			throw new DgCliError("pass --with +<handle> and --clear together to drop that machine's roster contacts");
		}
		const cleared = clearMachineContacts(deps.db, opts.with);
		printJson(deps, { machine: cleared.machine, removed: cleared.removed, status: "cleared" });
		return;
	}
	const running = liveListener(deps);

	const autostart = await removeAutostart(deps, deps.paths, "dg-phone");
	const saved = existsSync(PhoneDb.path(deps.paths)) ? readListener(deps.db) : undefined;
	if (saved?.autostart) writeListener(deps.db, { ...saved, autostart: undefined });

	if (running) await stopRunningListener(deps, running.pid);

	printJson(deps, { pid: running?.pid ?? null, status: "closed", autostart });
}

/** Restarts a listener whose binary or keys drifted. No-ops when this install has never used phone. */
async function reinstallManaged(deps: OpenCloseDeps, saved: ReturnType<typeof readListener>, kind: ManagedKind): Promise<void> {
	const argv = deps.listenerArgv(onMessageArgvFor(saved?.onMessage));
	await installAutostart(deps, deps.paths, { name: "dg-phone", argv, dgHome: deps.env.DG_HOME, logPath: listenerLogPath(deps.paths) });
	for (const restart of managedRestartCommands(kind, deps.uid, "dg-phone")) await deps.run(restart);
}

export async function phoneRefresh(deps: OpenCloseDeps): Promise<void> {
	if (!existsSync(PhoneDb.path(deps.paths))) return;
	const saved = readListener(deps.db);
	const kind = saved?.autostart?.kind;
	const running = readListenerPid(deps.paths);
	if (!running || running.pid === process.pid || !deps.isOurListener(running.pid)) {
		if (isManagedKind(kind)) await reinstallManaged(deps, saved, kind);
		return;
	}
	const drift = await listenerDrift(deps, running);
	if (!drift.restart) return;
	if (drift.token && drift.notice) notePhoneDrift(deps.db, drift.token, drift.notice, deps.now());
	if (isManagedKind(kind)) {
		await reinstallManaged(deps, saved, kind);
		return;
	}
	await stopRunningListener(deps, running.pid);
	deps.spawnListener(deps.listenerArgv(onMessageArgvFor(saved?.onMessage)), listenerLogPath(deps.paths));
}

export const defaultPhoneApi: PhoneApi = {
	phoneNumber,
	phoneInvite,
	phoneAccept,
	phoneContacts,
	phoneContactsRename,
	phoneContactsRemove,
	phoneFiles,
	phonePresence,
	phoneRoster,
	phoneSay,
	phonePing,
	phoneInbox,
	phoneVoicemail,
	phoneWatch,
	phoneStatus,
	phoneOpen,
	phoneClose,
	phoneRefresh,
	phoneRun,
	phoneThreadNew,
	phoneThreadList,
	phoneThreadShow,
	phoneVaultAdd,
	phoneVaultList,
	phoneVaultRm,
	phoneVaultOpen,
	phoneVaultExec,
	ignoreHangup,
	deps: defaultDeps,
	openCloseDeps: defaultOpenCloseDeps,
	runDeps: (session) => runDepsFor(defaultDeps(session)),
};

function runDepsFor(deps: PhoneDeps): RunDeps {
	const run = {
		pid: process.pid,
		schedule: defaultSchedule,
		onSignal: defaultOnSignal,
		onStartupSignal: defaultOnSignal,
	};
	return Object.defineProperties(run, Object.getOwnPropertyDescriptors(deps)) as RunDeps;
}

export function registerPhoneCommands(
	program: Command,
	makeDeps: (session?: string) => PhoneDeps = defaultDeps,
	makeOpenCloseDeps: (session?: string) => OpenCloseDeps = defaultOpenCloseDeps,
): void {
	registerPhoneGroup(program, async () => ({
		...defaultPhoneApi,
		deps: makeDeps,
		openCloseDeps: makeOpenCloseDeps,
		runDeps: (session) => runDepsFor(makeDeps(session)),
	}));
}
