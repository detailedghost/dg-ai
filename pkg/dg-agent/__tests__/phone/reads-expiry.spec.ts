import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";
import { resolveDgPaths } from "@dg/common/node";
import { MESSAGE_TTL_SECONDS, PHI_TTL_SECONDS, PhoneDb } from "../../src/phone/db";
import { makeTempHome } from "./fake-pool";

const START = 1_800_000_000;
let home: string;
let now = START;
let db: PhoneDb;

beforeEach(() => {
	now = START;
	home = makeTempHome("dg-phone-expiry-");
	db = PhoneDb.open(resolveDgPaths({ env: { DG_HOME: home } }), () => now);
});

afterEach(() => {
	db.close();
	rmSync(home, { recursive: true, force: true });
});

function add(id: string, extra: { phi?: boolean; ext?: string } = {}): void {
	db.addMessage({ id, direction: "in", ts: START, sender: "npub1w", contact: "npub1w", text: id, call: 0, phi: extra.phi === true, ...(extra.ext ? { ext: extra.ext } : {}) });
}

describe("reads of rows that expired before a prune ran", () => {
	it.each([undefined, "kit"])("leave an expired PHI row out of every read (ext %p)", (ext) => {
		add("phi", { phi: true, ...(ext ? { ext } : {}) });
		add("plain", ext ? { ext } : {});
		now = START + PHI_TTL_SECONDS + 1;

		expect(db.unreadFor(ext ?? null).map((row) => row.id)).toEqual(["plain"]);
		expect(db.recentMessages(10, undefined, undefined, { ext: ext ?? null }).map((row) => row.id)).toEqual(["plain"]);
		expect(Object.values(db.waitingByExtension()).reduce((sum, count) => sum + count, 0)).toBe(ext ? 1 : 0);
		if (!ext) {
			expect(db.unreadMessages().map((row) => row.id)).toEqual(["plain"]);
			expect(db.nextDeliverable(5)?.id).toBe("plain");
		}
		expect(db.takeUnreadFor(ext ?? null).map((row) => row.id)).toEqual(["plain"]);
	});

	it.each([undefined, "kit"])("leave a row older than the message TTL out of every read (ext %p)", (ext) => {
		add("plain", ext ? { ext } : {});
		now = START + MESSAGE_TTL_SECONDS + 1;

		expect(db.unreadFor(ext ?? null)).toEqual([]);
		expect(db.recentMessages(10, undefined, undefined, { ext: ext ?? null })).toEqual([]);
		expect(db.waitingByExtension()).toEqual({});
		expect(db.unreadMessages()).toEqual([]);
		expect(db.nextDeliverable(5)).toBeUndefined();
		expect(db.stuckMessages(0)).toEqual([]);
		expect(db.takeUnreadFor(ext ?? null)).toEqual([]);
	});
});
