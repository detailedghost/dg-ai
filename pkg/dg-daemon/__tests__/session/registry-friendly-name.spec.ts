import { afterEach, describe, expect, it } from "bun:test";
import { resolveDgPaths } from "@dg/common/node";
import { ANIMALS, COLORS } from "../../src/session/friendly-names";
import type { PersistedSession } from "../../src/session/persistence";
import { SessionRegistry } from "../../src/session/registry";
import {
	cleanupDgHome,
	freshDgHome,
	freshTempDir,
	removeScratchDirs,
} from "../utils/daemon-harness";

let dgHome: string;

afterEach(() => {
	removeScratchDirs();
	cleanupDgHome(dgHome);
});

function memoryStore(rows: PersistedSession[] = []) {
	const saved = new Map(rows.map((row) => [row.sessionId, row]));
	return {
		saved,
		store: {
			saveSession: (row: PersistedSession) => void saved.set(row.sessionId, row),
			loadSessions: () => [...saved.values()],
			archiveSession: () => undefined,
			pruneArchive: () => ({ sessions: 0, messages: 0 }),
			walPageCount: () => 0,
			checkpointPassive: () => undefined,
		},
	};
}

function registryWith(seams: ConstructorParameters<typeof SessionRegistry>[1]) {
	dgHome = freshDgHome();
	return new SessionRegistry(resolveDgPaths({ env: { DG_HOME: dgHome } }), seams);
}

const input = () => ({
	cwd: freshTempDir("dg-friendly-cwd"),
	agentIdentity: "agent",
	role: "agent" as const,
});

describe("SessionRegistry friendly names", () => {
	it("gives a new session a name built from the seeded random source", () => {
		const registry = registryWith({ random: () => 0 });

		const session = registry.create(input());

		expect(session.friendlyName).toBe(`${COLORS[0]}-${ANIMALS[0]}`);
	});

	it("gives two live sessions different names even when the random source repeats", () => {
		const registry = registryWith({ random: () => 0 });

		const first = registry.create(input());
		const second = registry.create(input());

		expect(second.friendlyName).not.toBe(first.friendlyName);
	});

	it("keeps the name for the life of the session", () => {
		const registry = registryWith({ random: () => 0.3 });
		const session = registry.create(input());
		const name = session.friendlyName;

		registry.touch(session.sessionId);
		registry.noteCliAttached(session.sessionId);

		expect(registry.get(session.sessionId)?.friendlyName).toBe(name);
	});

	it("lists the name next to the session id", () => {
		const registry = registryWith({ random: () => 0 });
		const session = registry.create(input());

		expect(registry.list()).toEqual([
			expect.objectContaining({
				sessionId: session.sessionId,
				friendlyName: session.friendlyName,
			}),
		]);
	});

	it("saves the name with the session", () => {
		const { saved, store } = memoryStore();
		const registry = registryWith({ store, random: () => 0 });

		const session = registry.create(input());

		expect(saved.get(session.sessionId)?.friendlyName).toBe(session.friendlyName);
	});

	it("restores a saved name after a restart", () => {
		const { store } = memoryStore();
		const first = registryWith({ store });
		const session = first.create(input());

		const restored = registryWith({ store });

		expect(restored.get(session.sessionId)?.friendlyName).toBe(session.friendlyName);
	});

	it("names a restored session saved before names existed, and saves that name", () => {
		const legacy: PersistedSession = {
			sessionId: "legacy-1",
			token: "legacy-token-value",
			cwd: freshTempDir("dg-friendly-legacy"),
			agentIdentity: "claude",
			role: "agent",
			state: "active",
			cliAttached: false,
			createdAt: 1,
			lastActivityAt: 1,
		};
		const { saved, store } = memoryStore([legacy]);

		const registry = registryWith({ store, random: () => 0 });

		const name = registry.get("legacy-1")?.friendlyName;
		expect(name).toBe(`${COLORS[0]}-${ANIMALS[0]}`);
		expect(saved.get("legacy-1")?.friendlyName).toBe(name);
	});

	it("does not reuse the name of a restored session", () => {
		const taken: PersistedSession = {
			sessionId: "kept",
			token: "kept-token-value",
			cwd: freshTempDir("dg-friendly-kept"),
			agentIdentity: "claude",
			friendlyName: `${COLORS[0]}-${ANIMALS[0]}`,
			role: "agent",
			state: "active",
			cliAttached: false,
			createdAt: 1,
			lastActivityAt: 1,
		};
		const { store } = memoryStore([taken]);
		const registry = registryWith({ store, random: () => 0 });

		const fresh = registry.create(input());

		expect(fresh.friendlyName).not.toBe(taken.friendlyName);
	});

	it("frees the name once its session closes", () => {
		const registry = registryWith({ random: () => 0 });
		const first = registry.create(input());
		registry.close(first.sessionId, "cli");

		const second = registry.create(input());

		expect(second.friendlyName).toBe(first.friendlyName);
	});
});
