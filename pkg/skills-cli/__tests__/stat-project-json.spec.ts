import { describe, expect, test } from "bun:test";
import type { Item, Session } from "../src/stat/model";
import {
	emptyJson,
	legacyStatus,
	projectJson,
	toLegacyModel,
} from "../src/stat/project-json";

const T = Date.UTC(2026, 11, 8, 14, 0);

const session: Session = {
	id: "s1",
	repo: "/repo",
	startedAt: T,
	lastActivityAt: T,
	lastSeenAt: null,
	nextSeq: 5,
};

function item(seq: number, extra: Partial<Item> = {}): Item {
	return {
		id: seq,
		sessionId: "s1",
		seq,
		kind: "task",
		text: `item ${seq}`,
		status: "queued",
		statusAt: T,
		eta: null,
		ref: null,
		ask: null,
		pinned: false,
		after: [],
		createdAt: T,
		updatedAt: T,
		doneAt: null,
		...extra,
	};
}

const blocking = { action: "reload", reply: "go", blocking: true, at: T };
const optional = { action: "pick", reply: null, blocking: false, at: T };

describe("project-json", () => {
	test("projectJson has the contract shape", () => {
		const json = projectJson(session, [item(1, { eta: "~1 hr", ref: "wf_1", pinned: true, after: [2] })]);
		expect(json).toEqual({
			open: [
				{
					order: "1",
					owner: "agent",
					status: "queued",
					text: "item 1",
					eta: "~1 hr",
					children: [],
					id: 1,
					kind: "task",
					ref: "wf_1",
					ask: null,
					pinned: true,
					after: [2],
					createdAt: new Date(T).toISOString(),
					updatedAt: new Date(T).toISOString(),
					doneAt: null,
				},
			],
			done: [],
			total: null,
			session: { id: "s1", repo: "/repo", startedAt: new Date(T).toISOString(), lastSeenAt: null },
		});
	});

	test("an open blocking ask is blocked-user and an optional ask needs-user, both owned by the user", () => {
		const json = projectJson(session, [item(1, { ask: blocking }), item(2, { ask: optional })]);
		expect(json.open.map((i) => [i.status, i.owner])).toEqual([
			["blocked-user", "user"],
			["needs-user", "user"],
		]);
		expect(json.open[0]?.ask).toEqual({ action: "reload", reply: "go", blocking: true });
	});

	test("an open ask wins over parked and failed", () => {
		expect(legacyStatus(item(1, { status: "parked", ask: blocking }))).toBe("blocked-user");
		expect(legacyStatus(item(1, { status: "failed", ask: optional }))).toBe("needs-user");
		expect(legacyStatus(item(1, { status: "done", ask: blocking }))).toBe("done");
	});

	test("a done item lands in done with eta null and owner null", () => {
		const json = projectJson(session, [item(1, { status: "done", eta: "~1 hr", doneAt: T })]);
		expect(json.open).toEqual([]);
		expect(json.done[0]).toMatchObject({ status: "done", eta: null, owner: null, doneAt: new Date(T).toISOString() });
	});

	test("an eta outside the buckets gives eta null", () => {
		expect(projectJson(session, [item(1, { eta: "soon" })]).open[0]?.eta).toBeNull();
		expect(toLegacyModel([item(1, { eta: "soon" })]).open[0]?.eta).toBeUndefined();
	});

	test("toLegacyModel orders open by seq and done by done time, with seq and empty children", () => {
		const model = toLegacyModel([
			item(3),
			item(1, { ask: blocking }),
			item(4, { status: "done", doneAt: T + 2 }),
			item(2, { status: "done", doneAt: T + 1 }),
		]);
		expect(model.open.map((i) => [i.seq, i.status])).toEqual([
			[1, "blocked-user"],
			[3, "queued"],
		]);
		expect(model.done.map((i) => i.seq)).toEqual([2, 4]);
		expect(model.open.every((i) => i.children.length === 0)).toBe(true);
	});

	test("emptyJson covers no session, a session with no row, and a newer database", () => {
		expect(emptyJson({ kind: "no-session" })).toEqual({ kind: "no-session", open: [], done: [], total: null, session: null });
		expect(emptyJson({ sessionId: "s1" }).session).toEqual({ id: "s1", repo: null, startedAt: null, lastSeenAt: null });
		expect(emptyJson({ kind: "stat-db-newer" }).kind).toBe("stat-db-newer");
	});
});
