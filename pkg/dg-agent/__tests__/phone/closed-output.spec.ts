import { afterEach, beforeEach, describe, expect, it, setDefaultTimeout, spyOn } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveDgPaths } from "@dg/common/node";
import { phoneVoicemail, phoneWatch, type PhoneDeps } from "../../src/phone/commands";
import { PhoneDb } from "../../src/phone/db";
import { createFakePool, makePhoneDeps } from "./fake-pool";

const CLOSED = "cannot write to stdout; messages not printed stay unread";
const NOW = Math.floor(Date.now() / 1000);

setDefaultTimeout(30_000);

let home: string;
let deps: PhoneDeps;
let printed: string[];

beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "phone-closed-output-"));
	printed = [];
});

afterEach(() => {
	deps?.db.close();
	rmSync(home, { recursive: true, force: true });
});

function open(allowed: number): PhoneDeps {
	deps = makePhoneDeps({ home, pool: createFakePool(), write: () => {}, now: NOW });
	deps.write = async (text) => {
		if (printed.length >= allowed) throw Object.assign(new Error("broken pipe"), { code: "EPIPE" });
		printed.push((JSON.parse(text) as { id: string }).id);
	};
	for (const id of ["m1", "m2", "m3"]) {
		deps.db.addMessage({ id, direction: "in", ts: NOW, sender: "npub1peer", contact: "npub1peer", text: id, call: 0 });
	}
	return deps;
}

const unread = (ext: string | null) => deps.db.unreadFor(ext).map((row) => row.id);

describe("a reader that closes the output of dg", () => {
	it("leaves every row unread when nothing was printed", async () => {
		await expect(phoneVoicemail(open(0))).rejects.toThrow(CLOSED);
		expect(unread(null)).toEqual(["m1", "m2", "m3"]);
	});

	it("keeps only the printed row read", async () => {
		await expect(phoneVoicemail(open(1))).rejects.toThrow(CLOSED);
		expect(printed).toEqual(["m1"]);
		expect(unread(null)).toEqual(["m2", "m3"]);
	});

	it("leaves the unprinted rows unread when the reader stops draining the output", async () => {
		open(3);
		deps.write = (text) => (printed.length === 0 ? Promise.resolve(void printed.push((JSON.parse(text) as { id: string }).id)) : new Promise<void>(() => {}));
		deps.printWaitMs = 20;

		await expect(phoneVoicemail(deps)).rejects.toThrow(CLOSED);

		expect(printed).toEqual(["m1"]);
		expect(unread(null)).toEqual(["m2", "m3"]);
	});

	it.each([false, true])("stops when the reader does not drain the waiting line (text %p)", async (text) => {
		open(3);
		deps.db.takeUnreadFor(null);
		deps.db.addMessage({ id: "k1", direction: "in", ts: NOW, sender: "npub1peer", contact: "npub1peer", text: "k1", call: 0, ext: "kit" });
		deps.write = () => new Promise<void>(() => {});
		deps.printWaitMs = 20;

		await expect(phoneVoicemail(deps, { text })).rejects.toThrow(CLOSED);
	});

	it("names a database failure of the waiting line, not the output", async () => {
		open(3);
		const broken = spyOn(deps.db, "waitingByExtension").mockImplementation(() => {
			throw new Error("database is locked");
		});
		try {
			await expect(phoneVoicemail(deps)).rejects.toThrow("database is locked");
		} finally {
			broken.mockRestore();
		}
	});

	it("removes the read marks of one agent and leaves the marks of another", async () => {
		open(1);
		deps.db.takeUnreadFor("kit");
		await expect(phoneVoicemail(deps, { as: "merc" })).rejects.toThrow(CLOSED);
		expect(unread("merc")).toEqual(["m2", "m3"]);
		expect(unread("kit")).toEqual([]);
	});

	it.each([undefined, "merc"])("keeps the mark of a reader that took the same row in the same second (%p)", async (as) => {
		open(0);
		const write = deps.write;
		deps.write = (text) => {
			deps.db.finishImage("m2", "m2", null);
			deps.db.takeUnreadFor(as ?? null);
			return write(text);
		};

		await expect(phoneVoicemail(deps, { as })).rejects.toThrow(CLOSED);

		expect(unread(as ?? null)).toEqual(["m1", "m3"]);
	});

	it("keeps a row read that the hook delivered in the same second", async () => {
		open(0);
		const write = deps.write;
		deps.write = (text) => {
			deps.db.markRead(["m2"]);
			return write(text);
		};

		await expect(phoneVoicemail(deps)).rejects.toThrow(CLOSED);

		expect(unread(null)).toEqual(["m1", "m3"]);
	});

	it("says how many rows it could not mark unread again", async () => {
		open(1);
		const broken = spyOn(deps.db, "releaseUnread").mockImplementation(() => {
			throw new Error("database is locked");
		});
		try {
			await expect(phoneVoicemail(deps)).rejects.toThrow(
				"cannot write to stdout; 2 not printed and could not be marked unread again: database is locked",
			);
		} finally {
			broken.mockRestore();
		}
	});

	it("reports a database fault as it is and leaves the rows unread", async () => {
		open(3);
		const fault = Object.assign(new Error("disk I/O error"), { code: "SQLITE_IOERR" });
		const broken = spyOn(deps.db, "getContactByNpub").mockImplementation(() => {
			throw fault;
		});
		try {
			await expect(phoneVoicemail(deps)).rejects.toBe(fault);
		} finally {
			broken.mockRestore();
		}
		expect(unread(null)).toEqual(["m1", "m2", "m3"]);
	});

	it("ends watch and leaves the row unread", async () => {
		await expect(phoneWatch({ for: "5" }, open(0), () => 0)).rejects.toThrow(CLOSED);
		expect(unread(null)).toEqual(["m1", "m2", "m3"]);
	});

	it("gives the rows back only one time when the database is locked at the output deadline", async () => {
		open(3);
		let clock = 0;
		deps.write = async () => void (clock += 9_000);
		const now = spyOn(performance, "now").mockImplementation(() => clock);
		const broken = spyOn(deps.db, "releaseUnread").mockImplementation(() => {
			throw new Error("database is locked");
		});
		try {
			await expect(phoneWatch({ for: "1" }, deps, () => 0)).rejects.toThrow(
				"the output time ended; 2 not printed and could not be marked unread again: database is locked",
			);
			expect(broken).toHaveBeenCalledTimes(1);
		} finally {
			broken.mockRestore();
			now.mockRestore();
		}
	});

	it("gives a message that arrives during a slow print no new output time", async () => {
		open(3);
		const write = deps.write;
		let clock = 0;
		deps.write = async (text) => {
			clock += 2_000;
			await write(text);
			if (printed.length === 3) deps.db.addMessage({ id: "late", direction: "in", ts: NOW, sender: "npub1peer", contact: "npub1peer", text: "late", call: 0 });
		};
		deps.now = () => NOW + clock / 1_000;
		const now = spyOn(performance, "now").mockImplementation(() => clock);
		try {
			await phoneWatch({ for: "1" }, deps, () => 0);
		} finally {
			now.mockRestore();
		}
		expect(printed).toEqual(["m1", "m2", "m3"]);
		expect(unread(null)).toEqual(["late"]);
	});

	it("ends watch when a slow reader outlasts the bound and leaves the unprinted row unread", async () => {
		open(3);
		const write = deps.write;
		let clock = 0;
		deps.write = async (text) => {
			clock += 4_000;
			await write(text);
		};
		const now = spyOn(performance, "now").mockImplementation(() => clock);
		try {
			await phoneWatch({ for: "1" }, deps, () => 0);
		} finally {
			now.mockRestore();
		}
		expect(printed).toEqual(["m1", "m2"]);
		expect(unread(null)).toEqual(["m3"]);
	});

	it.skipIf(process.platform === "win32")("keeps rows unread in a real process whose pipe has no reader", async () => {
		open(0).db.close();
		const entry = join(import.meta.dir, "..", "..", "src", "index.ts");
		const child = Bun.spawn(["sh", "-c", '{ "$0" "$1" phone unread; echo "$?" >&2; } | true', process.execPath, entry], {
			env: { ...process.env, DG_HOME: home, DG_PATH_FENCE: home },
			stdout: "ignore",
			stderr: "pipe",
		});
		const err = await new Response(child.stderr).text();
		await child.exited;

		deps.db = PhoneDb.open(resolveDgPaths({ env: { DG_HOME: home } }), () => NOW);
		expect(err).toBe(`dg agent: ${CLOSED}\n1\n`);
		expect(unread(null)).toEqual(["m1", "m2", "m3"]);
	});
});
