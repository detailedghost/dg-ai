import { nip19 } from "nostr-tools";
import { MAX_PUBLISH_CONFIRM_MS, MIN_PUBLISH_CONFIRM_MS, resolvePublishConfirmMs } from "../pkg/dg-agent/src/phone/delivery";
import { beatRelays, BUSY_ANSWER_CAP, ONLINE_GAP_SECONDS, PING_ANSWER_CAP, PRESENCE_FANOUT, RECEIPT_BACKLOG, RECEIPT_IDS_PER_RUMOR } from "../pkg/dg-agent/src/phone/presence";
import { MAX_PENDING_IMAGES, MAX_PENDING_IMAGES_PER_SENDER } from "../pkg/dg-agent/src/phone/receive";
import { type DiscoveredAgent, namesForRoster, preferNewer, rosterEligible } from "../pkg/dg-agent/src/phone/names";
import { parseRosterBody, planRosterFlush, type PushState, type RosterAgent, rosterDocument, rosterHash } from "../pkg/dg-agent/src/phone/roster";
import {
	dedupeHandle,
	FUTURE_SKEW_SECONDS,
	HELD_PER_SENDER,
	HELD_TOTAL,
	MAX_THREAD_MEMBERS,
	heldLogLine,
	hasInvalidPTag,
	isThreadRumor,
	participantPubs,
	pendingIdsToDrop,
	pTagPubs,
	rumorSubject,
	slugHandle,
	threadHandleBody,
	threadRoomId,
} from "../pkg/dg-agent/src/phone/thread";
import { party } from "./phone-fixtures";

const NOW = 1_800_000_000;

const npub = (name: string): string => nip19.npubEncode(party(`rules:${name}`).pub);
const pub = (name: string): string => party(`rules:${name}`).pub;

const CONFIRM_ENV: (string | null)[] = [
	null,
	"",
	"   ",
	"7000",
	" 9000 ",
	"\t7000\n",
	"0x1B58",
	"0X1b58",
	"0b1010",
	"0o20000",
	"1e4",
	"1E4",
	".5e4",
	"+8000",
	"-8000",
	"8000.6",
	"7999.5",
	"Infinity",
	"-Infinity",
	"+Infinity",
	"infinity",
	"NaN",
	"abc",
	"1_000",
	"0x",
	"0xZZ",
	"1e999",
	"12 34",
	" 7000 ",
	"﻿7000",
	"0.1e5",
	"5.",
	"1.5e+4",
	"99999999",
	"0",
	"00012000",
	"١٢٣",
];

const BEAT_RELAY_SETS: string[][] = [
	["wss://nos.lol", "wss://relay.damus.io/", "wss://relay.primal.net"],
	["wss://nos.lol", "wss://relay.example", "wss://NOS.lol/"],
	["wss://nos.lol"],
	[],
	["relay.damus.io", "wss://relay.example"],
	["wss://RELAY.DAMUS.IO:443/x", "wss://nos.lol"],
	["wss://nos.lol.", "wss://relay.example"],
	["ws://relay.primal.net", "wss://relay.example"],
	["wss://relay.damus.io.evil.example", "wss://nos.lol"],
	["https://nos.lol", "wss://relay.example"],
	["wss://[::1]", "wss://nos.lol"],
	["wss://user@nos.lol:7447/path?q=1", "wss://relay.example"],
	["wss://", "wss://relay.example"],
	["", "wss://nos.lol"],
];

const CONFIRM_SETTING: (number | null)[] = [null, 15000, 3, 99999, 12345.5, 0, -1, 7000.5];

const SUBJECTS: string[] = [
	"ops",
	"Ops Room",
	"  padded  ",
	"UPPER_and-lower 123",
	"a--b",
	"---",
	"",
	"x".repeat(40),
	`${"y".repeat(31)}-z`,
	`${"y".repeat(32)}-z`,
	"café über",
	"İstanbul",
	"Kelvin",
	"İ",
	"😀 party",
	"日本語",
	"1 2 3",
	"tab\tand\nnewline",
	"ıİ",
	"ssß",
];

function agent(handle: string, runtime?: RosterAgent["runtime"], owner = handle): RosterAgent {
	return { handle, npub: npub(owner), ...(runtime ? { runtime } : {}) };
}

const rosterBodies = (): { name: string; raw: string }[] => {
	const kit = agent("kit", "claude");
	const body = (value: unknown): string => JSON.stringify(value);
	return [
		{ name: "valid", raw: body({ v: 1, agents: [kit] }) },
		{ name: "version-float", raw: '{"v":1.0,"agents":[]}' },
		{ name: "version-exponent", raw: '{"v":1e0,"agents":[]}' },
		{ name: "version-string", raw: '{"v":"1","agents":[]}' },
		{ name: "version-two", raw: body({ v: 2, agents: [] }) },
		{ name: "version-missing", raw: body({ agents: [] }) },
		{ name: "array-body", raw: "[]" },
		{ name: "null-body", raw: "null" },
		{ name: "not-json", raw: "{oops" },
		{ name: "agents-object", raw: '{"v":1,"agents":{}}' },
		{ name: "duplicate-version-key", raw: '{"v":2,"v":1,"agents":[]}' },
		{ name: "duplicate-agents-key", raw: `{"v":1,"agents":[],"agents":[${JSON.stringify(kit)}]}` },
		{ name: "duplicate-handle-key", raw: `{"v":1,"agents":[{"handle":"old","handle":"kit","npub":"${kit.npub}"}]}` },
		{ name: "bad-handle", raw: body({ v: 1, agents: [{ handle: "Bad", npub: kit.npub }] }) },
		{ name: "bad-npub", raw: body({ v: 1, agents: [{ handle: "ok", npub: "nope" }] }) },
		{ name: "bad-runtime-dropped", raw: body({ v: 1, agents: [{ handle: "ok", npub: kit.npub, runtime: "emacs" }] }) },
		{ name: "number-runtime", raw: body({ v: 1, agents: [{ handle: "ok", npub: kit.npub, runtime: 3 }] }) },
		{ name: "dup-handle", raw: body({ v: 1, agents: [kit, { handle: "kit", npub: npub("other") }] }) },
		{ name: "dup-npub", raw: body({ v: 1, agents: [kit, { handle: "kit2", npub: kit.npub }] }) },
		{ name: "non-object-entry", raw: body({ v: 1, agents: [1, null, "x", [], kit] }) },
		{ name: "unsorted", raw: body({ v: 1, agents: [agent("zed", "dg"), agent("a-1", "grok"), agent("a10", "codex"), agent("a2")] }) },
		{ name: "over-limit", raw: body({ v: 1, agents: Array.from({ length: 18 }, (_, i) => agent(`b${i}`, "dg")) }) },
		{ name: "hard-cap-exact", raw: body({ v: 1, agents: Array.from({ length: 64 }, (_, i) => agent(`c${i}`, "dg")) }) },
		{ name: "over-hard-cap", raw: body({ v: 1, agents: Array.from({ length: 65 }, (_, i) => agent(`d${i}`, "dg")) }) },
		{ name: "huge-body", raw: body({ v: 1, agents: [], pad: "x".repeat(9000) }) },
		{ name: "extra-fields", raw: body({ v: 1, note: "ignored", agents: [{ ...kit, extra: true }] }) },
		{ name: "lone-surrogate-handle", raw: String.raw`{"v":1,"agents":[{"handle":"\ud800","npub":"${kit.npub}"},${JSON.stringify(agent("ok", "dg"))}]}` },
		{ name: "lone-surrogate-npub", raw: String.raw`{"v":1,"agents":[{"handle":"bad","npub":"\udc00"},${JSON.stringify(kit)}]}` },
		{ name: "lone-surrogate-runtime", raw: String.raw`{"v":1,"agents":[{"handle":"kit","npub":"${kit.npub}","runtime":"\ud800"}]}` },
		{ name: "lone-surrogate-root-key", raw: String.raw`{"\ud800":1,"v":1,"agents":[${JSON.stringify(kit)}]}` },
		{ name: "lone-surrogate-agent-key", raw: String.raw`{"v":1,"agents":[{"\udc00":1,"handle":"kit","npub":"${kit.npub}"}]}` },
	];
};

const hashLists = (): { name: string; agents: RosterAgent[] }[] => [
	{ name: "empty", agents: [] },
	{ name: "one", agents: [agent("kit", "claude")] },
	{ name: "unsorted", agents: [agent("zed", "dg"), agent("a-1", "grok"), agent("a10", "codex"), agent("a2"), agent("a1", "claude")] },
	{ name: "digits-and-dashes", agents: [agent("a-b"), agent("a1b"), agent("ab"), agent("a--b"), agent("a-1"), agent("a0")] },
	{ name: "same-handle-two-npubs", agents: [agent("kit", "claude", "one"), agent("kit", "codex", "two")] },
];

const FLUSH_STATES: (PushState | null)[] = [
	null,
	{ dirty: false, notBefore: 0, hash: "", since: 0, cursor: 0 },
	{ dirty: true, notBefore: 12, hash: "h", since: 10, cursor: 0 },
	{ dirty: true, notBefore: 12, hash: "old", since: 10, cursor: 3 },
	{ dirty: true, notBefore: 0, hash: "h", since: 0, cursor: 1 },
];

const FLUSH_PEER_SETS: string[][] = [[], ["a"], ["b", "a"], ["npub1", "npub10", "npub2", "Npub3"], Array.from({ length: 20 }, (_, i) => `npub${i}`)];

function flushRows() {
	const rows = [];
	for (const [stateIndex, state] of FLUSH_STATES.entries()) {
		for (const [peerIndex, peers] of FLUSH_PEER_SETS.entries()) {
			for (const now of [0, 2, 12, 31]) {
				for (const sentMode of ["none", "all", "half"] as const) {
					const sent = new Map<string, string>();
					peers.forEach((peer, index) => {
						if (sentMode === "all") sent.set(peer, "h");
						if (sentMode === "half" && index % 2 === 0) sent.set(peer, "h");
					});
					for (const agentCount of [0, 2]) {
						const input = { now, hash: "h", agentCount, peers, sent, state: state ?? undefined };
						const plan = planRosterFlush(input);
						rows.push({
							now,
							hash: "h",
							agentCount,
							peers,
							sent: Object.fromEntries(sent),
							state,
							planState: plan.state,
							planSend: plan.send,
							key: `${stateIndex}/${peerIndex}/${sentMode}`,
						});
					}
				}
			}
		}
	}
	return rows;
}

const discovered = (): { name: string; limit: number; now: number; agents: DiscoveredAgent[] }[] => {
	const row = (handle: string, runtime: DiscoveredAgent["runtime"], current: boolean, activeAt?: number): DiscoveredAgent => ({
		runtime,
		name: handle,
		handle,
		current,
		...(activeAt === undefined ? {} : { activeAt }),
	});
	return [
		{
			name: "current-wins-the-cap",
			limit: 1,
			now: NOW,
			agents: [row("zed", "grok", false), row("dante", "claude", true), row("dante", "codex", false)],
		},
		{ name: "zero-limit", limit: 0, now: NOW, agents: [row("a", "dg", true)] },
		{
			name: "activity-then-handle",
			limit: 2,
			now: NOW,
			agents: [row("old", "codex", false, NOW - 10), row("new", "codex", false, NOW - 1), row("same", "codex", false, NOW - 1), row("undated", "codex", false), row("running", "codex", true, NOW - 100)],
		},
		{ name: "tie-keeps-earlier-handle", limit: 1, now: NOW, agents: [row("mmm", "codex", false, NOW - 1), row("aaa", "codex", false, NOW - 1)] },
		{
			name: "window-edge",
			limit: 16,
			now: NOW,
			agents: [row("fresh", "codex", false, NOW - 86_400), row("stale", "codex", false, NOW - 86_401), row("running", "codex", true, NOW - 86_401), row("undated", "codex", false)],
		},
		{ name: "same-handle-two-runtimes", limit: 16, now: NOW, agents: [row("kit", "grok", false, NOW - 5), row("kit", "claude", false, NOW - 5), row("kit", "codex", false, NOW - 9)] },
		{ name: "digit-and-dash-handles", limit: 16, now: NOW, agents: [row("a-1", "dg", false), row("a1", "dg", false), row("a10", "dg", false), row("a2", "dg", false), row("a--b", "dg", false)] },
	];
};

const PEND_ROWS = (count: number, senders: number, base: number) =>
	Array.from({ length: count }, (_, i) => ({
		rumorId: `${(i * 7919).toString(16).padStart(4, "0")}${i % 3 === 0 ? "-x" : ""}`,
		sender: `s${i % senders}`,
		ts: base + (i % 4),
	}));

const tagSets = (): { name: string; tags: string[][] }[] => [
	{ name: "one-p", tags: [["p", pub("a")]] },
	{ name: "two-p", tags: [["p", pub("a")], ["p", pub("b")]] },
	{ name: "dup-p", tags: [["p", pub("a")], ["p", pub("a")]] },
	{ name: "subject-only", tags: [["subject", "ops"]] },
	{ name: "empty-subject", tags: [["subject", ""]] },
	{ name: "subject-without-value", tags: [["subject"]] },
	{ name: "bad-p", tags: [["p", "nothex"], ["p", pub("a")]] },
	{ name: "p-without-value", tags: [["p"], ["p", pub("a")]] },
	{ name: "upper-hex-p", tags: [["p", pub("a").toUpperCase()]] },
	{ name: "two-subjects", tags: [["subject", "first"], ["subject", "second"]] },
	{ name: "none", tags: [] },
];

export function receiveRulesFiles(): Record<string, string> {
	const render = (value: unknown): string => `${JSON.stringify(value, null, "\t")}\n`;
	const roomSets = [
		["npub1b", "npub1a"],
		["npub1a", "npub1b", "npub1a"],
		[npub("x"), npub("y"), npub("z")],
		[npub("z"), npub("y"), npub("x")],
		[],
	];
	const drops = [
		{ name: "empty", rows: [] },
		{ name: "under-cap", rows: PEND_ROWS(4, 1, 100) },
		{ name: "per-sender-cap", rows: PEND_ROWS(12, 1, 100) },
		{ name: "many-senders", rows: PEND_ROWS(60, 7, 100) },
		{ name: "all-tied", rows: Array.from({ length: 8 }, (_, i) => ({ rumorId: `id-${i}`, sender: "a", ts: 5 })) },
		{ name: "total-cap", rows: PEND_ROWS(120, 30, 200) },
	];
	return {
		"receive/rules.json": render({
			source:
				"resolvePublishConfirmMs, the thread helpers, pendingIdsToDrop, the roster parser, hash, document and flush plan, and namesForRoster from pkg/dg-agent/src/phone",
			publishConfirm: {
				minMs: MIN_PUBLISH_CONFIRM_MS,
				maxMs: MAX_PUBLISH_CONFIRM_MS,
				rows: CONFIRM_ENV.flatMap((env) =>
					CONFIRM_SETTING.map((setting) => ({
						env,
						setting,
						result: resolvePublishConfirmMs(env ?? undefined, setting ?? undefined),
					})),
				),
			},
			limits: {
				maxPendingImages: MAX_PENDING_IMAGES,
				maxPendingImagesPerSender: MAX_PENDING_IMAGES_PER_SENDER,
				maxThreadMembers: MAX_THREAD_MEMBERS,
				heldPerSender: HELD_PER_SENDER,
				heldTotal: HELD_TOTAL,
				futureSkewSeconds: FUTURE_SKEW_SECONDS,
				presenceFanout: PRESENCE_FANOUT,
				onlineGapSeconds: ONLINE_GAP_SECONDS,
				receiptIdsPerRumor: RECEIPT_IDS_PER_RUMOR,
				receiptBacklog: RECEIPT_BACKLOG,
				pingAnswerCap: PING_ANSWER_CAP,
				busyAnswerCap: BUSY_ANSWER_CAP,
			},
			beatRelays: BEAT_RELAY_SETS.map((relays) => ({ relays, result: beatRelays(relays) })),
			handles: SUBJECTS.map((subject) => ({
				subject,
				slug: slugHandle(subject),
				body: threadHandleBody(subject, "0123abcd".repeat(8)),
				bodyNoSubject: threadHandleBody(null, "0123abcd".repeat(8)),
			})),
			dedupe: [
				{ body: "ops", taken: [] },
				{ body: "ops", taken: ["#ops"] },
				{ body: "ops", taken: ["#ops", "#ops-2", "#ops-3"] },
				{ body: "x".repeat(32), taken: [`#${"x".repeat(32)}`] },
				{ body: "x".repeat(40), taken: [] },
				{ body: `${"y".repeat(31)}-`, taken: [] },
				{ body: "", taken: [] },
				{ body: "---", taken: [] },
				{ body: `${"z".repeat(31)}-a`, taken: [`#${"z".repeat(31)}`, `#${"z".repeat(30)}-2`] },
			].map((item) => ({ ...item, result: dedupeHandle(item.body, (candidate) => item.taken.includes(candidate)) })),
			roomIds: roomSets.map((npubs) => ({ npubs, id: threadRoomId(npubs) })),
			tags: tagSets().map((item) => ({
				name: item.name,
				sender: pub("sender"),
				tags: item.tags,
				pTagPubs: pTagPubs(item.tags),
				invalidP: hasInvalidPTag(item.tags),
				subject: rumorSubject(item.tags),
				isThread: isThreadRumor(item.tags),
				participants: participantPubs(pub("sender"), item.tags),
			})),
			held: { roomId: "0123abcd".repeat(8), logLine: heldLogLine("0123abcd".repeat(8)) },
			pendingDrops: drops.map((item) => ({ name: item.name, rows: item.rows, drop: pendingIdsToDrop(item.rows) })),
			roster: {
				bodies: rosterBodies().map((item) => ({ name: item.name, raw: item.raw, agents: parseRosterBody(item.raw) ?? null })),
				hashes: hashLists().map((item) => ({
					name: item.name,
					agents: item.agents,
					hash: rosterHash(item.agents),
					document: rosterDocument(item.agents),
				})),
				flush: flushRows(),
				names: discovered().map((item) => ({
					name: item.name,
					limit: item.limit,
					now: item.now,
					agents: item.agents,
					result: namesForRoster(item.agents, item.limit, item.now),
					eligible: item.agents.map((found) => rosterEligible(found, item.now)),
				})),
				preferNewer: [
					[{ activeAt: 5, index: 0 }, { activeAt: 4, index: 9 }],
					[{ activeAt: 4, index: 9 }, { activeAt: 5, index: 0 }],
					[{ activeAt: 5, index: 0 }, { index: 9 }],
					[{ index: 0 }, { activeAt: 5, index: 9 }],
					[{ activeAt: 5, index: 1 }, { activeAt: 5, index: 2 }],
					[{ activeAt: 5, index: 3 }, { activeAt: 5, index: 2 }],
					[{ index: 3 }, { index: 2 }],
					[{ index: 2 }, { index: 3 }],
				].map(([next, prev]) => ({ next, prev, wins: preferNewer(next as never, prev as never) })),
			},
		}),
	};
}
