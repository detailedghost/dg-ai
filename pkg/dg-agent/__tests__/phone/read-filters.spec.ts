import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { resolveDgPaths } from "@dg/common/node";
import { generateSecretKey, getPublicKey, nip19 } from "nostr-tools";
import { type InboxOpts, phoneInbox, phoneNumber, phoneVoicemail, phoneWatch, type PhoneDeps } from "../../src/phone/commands";
import { parseSince, textBlock } from "../../src/phone/read-view";
import { addContact, numberKeyId } from "../../src/phone/store";
import { createFakePool, makeHomeTracker, makePhoneDeps, parseNdjson } from "./fake-pool";
import { writeLegacyLine } from "./legacy-line-fixture";

const NOW = 1_800_000_000;

describe("phone messages filters", () => {
	let tracker: ReturnType<typeof makeHomeTracker>;
	let out: string[];
	let d: PhoneDeps;
	let mary: string;
	let bob: string;

	beforeEach(async () => {
		tracker = makeHomeTracker("dg-phone-read-filters-");
		out = [];
		d = { ...makePhoneDeps({ home: tracker.freshHome(), pool: createFakePool(), write: (text) => out.push(text), now: NOW }), sleep: async () => {} };
		tracker.trackDb(d.db);
		await phoneNumber({}, d);
		mary = nip19.npubEncode(getPublicKey(generateSecretKey()));
		bob = nip19.npubEncode(getPublicKey(generateSecretKey()));
		for (const [npub, handle] of [
			[mary, "mary"],
			[bob, "bob"],
		] as const) {
			addContact(d.db, { npub, handle, relays: ["wss://a.example"], keyId: numberKeyId(d.db), addedAt: NOW, via: "accept" });
		}
		d.db.insertThread({ id: "room", handle: "#ops", subject: "ops", key_id: "default", created_at: NOW, via: "local" });
		const add = (id: string, ts: number, sender: string, contact: string, text: string, over: { direction?: "in" | "out"; thread_id?: string; peer_ext?: string } = {}) =>
			d.db.addMessage({ id, ts, sender, contact, text, direction: over.direction ?? "in", call: 0, thread_id: over.thread_id, peer_ext: over.peer_ext ?? null });
		add("a0", NOW - 400, bob, bob, "Café au lait");
		add("a1", NOW - 300, mary, mary, "Hello World");
		add("a2", NOW - 200, "npub1self", mary, "reply to mary", { direction: "out" });
		add("a3", NOW - 100, bob, bob, "bob says hi");
		add("g1", NOW - 90, bob, "room", "hello ops", { thread_id: "room" });
		add("g2", NOW - 80, mary, "room", "line one\nline two\u001b[31m", { thread_id: "room" });
		add("a4", NOW - 10, mary, mary, "from ace", { peer_ext: "ace" });
		out = [];
	});

	afterEach(() => {
		tracker.cleanup();
	});

	function ids(opts: InboxOpts): unknown[] {
		out = [];
		phoneInbox(opts, d);
		const rows = parseNdjson(out) as Record<string, unknown>[];
		out = [];
		return rows.map((row) => row.id);
	}

	it("--from picks incoming rows of one contact, one-to-one and in groups", () => {
		expect(ids({ from: "+mary" })).toEqual(["a1", "g2", "a4"]);
		expect(ids({ from: "mary" })).toEqual(["a1", "g2", "a4"]);
		expect(ids({ from: "+mary/ace" })).toEqual(["a4"]);
		expect(ids({ from: "+mary", handle: "#ops" })).toEqual(["g2"]);
	});

	it("filters before -n, so the count is of matching rows", () => {
		expect(ids({ from: "+mary", n: "1" })).toEqual(["a4"]);
		expect(ids({ from: "+bob", n: "1" })).toEqual(["g1"]);
	});

	it("refuses an unknown contact, a group, and --from with --out", () => {
		expect(() => phoneInbox({ from: "+ghost" }, d)).toThrow("no contact +ghost");
		expect(() => phoneInbox({ from: "#ops" }, d)).toThrow('--from takes a contact, got "#ops"');
		expect(() => phoneInbox({ from: "+mary", out: true }, d)).toThrow("--from picks incoming messages; drop --out");
	});

	it("refuses a malformed --from when this machine has no phone store", () => {
		const empty = { ...d, paths: resolveDgPaths({ homeDir: tracker.freshHome(), env: {} }) };
		expect(() => phoneInbox({ from: "#ops" }, empty)).toThrow('--from takes a contact, got "#ops"');
		expect(() => phoneInbox({ from: "+alice/BAD" }, empty)).toThrow();
		expect(() => phoneInbox({ from: "+alice" }, empty)).not.toThrow();
	});

	it("--in and --out pick a direction and refuse to be used together", () => {
		expect(ids({ in: true })).toEqual(["a0", "a1", "a3", "g1", "g2", "a4"]);
		expect(ids({ out: true })).toEqual(["a2"]);
		expect(() => phoneInbox({ in: true, out: true }, d)).toThrow("use --in or --out, not both");
	});

	it("--since takes a duration or an ISO time and keeps the row on the boundary second", () => {
		expect(ids({ since: "100s" })).toEqual(["a3", "g1", "g2", "a4"]);
		expect(ids({ since: "95s" })).toEqual(["g1", "g2", "a4"]);
		expect(ids({ since: "2027-01-15T07:58:20Z" })).toEqual(["a3", "g1", "g2", "a4"]);
		expect(ids({ since: "2027-01-15T09:58:20+02:00" })).toEqual(["a3", "g1", "g2", "a4"]);
		expect(ids({ since: "1d" })).toEqual(["a0", "a1", "a2", "a3", "g1", "g2", "a4"]);
		expect(ids({ since: "2027-01-15T07:58:20.000Z" })).toEqual(["a3", "g1", "g2", "a4"]);
		expect(ids({ since: "2027-01-15T07:58:19.5Z" })).toEqual(["a3", "g1", "g2", "a4"]);
		expect(ids({ since: "2027-01-15T07:58:20.001Z" })).toEqual(["g1", "g2", "a4"]);
		for (const bad of ["yesterday", "2027-02-30", "2027-01-15T24:00Z", "2027-01-15T07:00+15:00", "1w", "-5m", "1969-12-31"]) {
			expect(() => phoneInbox({ since: bad }, d)).toThrow(`--since must be an ISO time like 2026-12-30T09:00Z or a duration like 30m, 2h or 1d, got "${bad}"`);
		}
	});

	it("--grep matches a substring and folds ASCII case only", () => {
		expect(ids({ grep: "HELLO" })).toEqual(["a1", "g1"]);
		expect(ids({ grep: "CAFé" })).toEqual(["a0"]);
		expect(ids({ grep: "CAFÉ" })).toEqual([]);
		expect(ids({ grep: "hello", from: "+bob" })).toEqual(["g1"]);
	});

	it("--text prints one indented block per row with control characters blanked", () => {
		phoneInbox({ from: "+mary", text: true }, d);
		expect(out.join("")).toBe(
			[
				"2027-01-15T07:55:00Z in +mary",
				"  Hello World",
				"",
				"2027-01-15T07:58:40Z in #ops +mary",
				"  line one",
				"  line two [31m",
				"",
				"2027-01-15T07:59:50Z in +mary/ace",
				"  from ace",
				"",
				"",
			].join("\n"),
		);
	});

	it("--text names the recipient of a sent row whose contact was removed", () => {
		d.db.addMessage({ id: "x1", ts: NOW - 1, sender: "npub1self", contact: "npub1gone", text: "bye", direction: "out", call: 0 });
		phoneInbox({ out: true, text: true, n: "1" }, d);
		expect(out.join("")).toBe("2027-01-15T07:59:59Z out npub1gone\n  bye\n\n");
	});

	it("--text with --meta prints only the headers", () => {
		phoneInbox({ out: true, text: true, meta: true }, d);
		expect(out.join("")).toBe("2027-01-15T07:56:40Z out +mary\n\n");
	});

	it("unread --text prints blocks, marks them read, and prints the waiting line as plain text", async () => {
		d.db.addMessage({ id: "k1", ts: NOW - 5, sender: mary, contact: mary, text: "for kit", direction: "in", call: 0, ext: "kit" });
		await phoneVoicemail(d, { text: true });
		const text = out.join("");
		expect(text).toContain("2027-01-15T07:58:20Z in +bob\n  bob says hi\n\n");
		expect(text.endsWith("\n\n1 unread for other agents: kit 1; read them with --as <ext>\n")).toBe(true);
		out = [];
		await phoneVoicemail(d, { text: true });
		expect(out.join("")).toBe("1 unread for other agents: kit 1; read them with --as <ext>\n");
	});

	it("watch --text prints the backlog as blocks", async () => {
		await phoneWatch({ for: "1", text: true }, d, () => 0.5);
		expect(out.join("")).toContain("2027-01-15T07:58:30Z in #ops +bob\n  hello ops\n\n");
		expect(d.db.unreadFor(null)).toEqual([]);
	});
});

describe("phone messages filters on an unmigrated line store", () => {
	let tracker: ReturnType<typeof makeHomeTracker>;

	beforeEach(() => {
		tracker = makeHomeTracker("dg-phone-read-filters-legacy-");
	});

	afterEach(() => {
		tracker.cleanup();
	});

	it("matches --from on the sender npub and finds no row for a +handle/ext", () => {
		const paths = resolveDgPaths({ env: { DG_HOME: tracker.freshHome() } });
		const mary = nip19.npubEncode(getPublicKey(generateSecretKey()));
		writeLegacyLine(paths, "default", {
			contact: mary,
			name: "mary",
			nsec: nip19.nsecEncode(generateSecretKey()),
			messages: [
				{ id: "l1", direction: "in", ts: NOW - 20, sender: mary, contact: mary, text: "from mary" },
				{ id: "l2", direction: "out", ts: NOW - 10, sender: "npub1self", contact: mary, text: "to mary" },
			],
		});
		const out: string[] = [];
		const deps = {
			paths,
			get db(): never {
				throw new Error("read-only command opened phone.db");
			},
			write: (text: string) => {
				out.push(text);
			},
			writeErr: () => {},
			now: () => NOW,
		} as unknown as PhoneDeps;
		const read = (opts: InboxOpts): unknown[] => {
			out.length = 0;
			phoneInbox(opts, deps);
			return (parseNdjson(out) as { id: string }[]).map((row) => row.id);
		};

		expect(read({ from: "+mary" })).toEqual(["l1"]);
		expect(read({ from: "+mary/ci" })).toEqual([]);
		expect(read({ out: true, grep: "TO" })).toEqual(["l2"]);
		expect(() => phoneInbox({ from: "+ghost" }, deps)).toThrow("no contact +ghost");
	});
});

describe("textBlock", () => {
	it("tags calls and system notices, names the file, and splits on every line break", () => {
		expect(textBlock({ ts: NOW, direction: "in", handle: null, from: "npub1x", text: "a\r\nb\u2028c", call: true, system: true })).toBe(
			"2027-01-15T08:00:00Z in npub1x (call) (system)\n  a\n  b\n  c\n\n",
		);
		expect(textBlock({ ts: NOW, direction: "in", handle: "+mary", text: "[image]", file: { path: "/p/f.png", type: "image/png" } })).toBe(
			"2027-01-15T08:00:00Z in +mary\n  [image]\n  file: /p/f.png (image/png, untrusted)\n\n",
		);
		expect(textBlock({ ts: NOW, direction: "in", handle: "+a\nb\u2028c", text: "x", file: { path: "/p\n/f.png", type: "image/png" } })).toBe(
			"2027-01-15T08:00:00Z in +a b c\n  x\n  file: /p /f.png (image/png, untrusted)\n\n",
		);
	});
});

describe("textBlock time", () => {
	it.each([-1, 253_402_300_800, Number.MAX_SAFE_INTEGER])("prints the raw number for %p, a time with no four-digit year since 1970", (ts) => {
		expect(textBlock({ ts, direction: "in", handle: "+mary", text: "x" })).toBe(`${ts} in +mary\n  x\n\n`);
	});
});

describe("parseSince", () => {
	it("reads a time with no zone as UTC, the zone --text prints", () => {
		expect(parseSince("2027-01-15", NOW)).toBe(NOW - 8 * 3_600);
		expect(parseSince("2027-01-15T09:30", NOW)).toBe(NOW + 5_400);
		expect(parseSince("2027-01-15 09:30:15Z", NOW)).toBe(NOW + 5_415);
	});
});
