import { relaySince, SINCE_MARGIN_SECONDS } from "../pkg/dg-agent/src/phone/since";
import { LOOKBACK_SECONDS, MESSAGE_TTL_SECONDS } from "../pkg/dg-agent/src/phone/db";
import { livenessDelayMs } from "../pkg/dg-agent/src/phone/listener";

const NOW = 1_800_000_000;

const SINCE_CASES: { name: string; cursor: number; now: number; margin?: number }[] = [
	{ name: "cursor-zero-falls-to-ttl", cursor: 0, now: NOW },
	{ name: "recent-cursor", cursor: NOW - 10, now: NOW },
	{ name: "cursor-at-lookback-edge", cursor: NOW - LOOKBACK_SECONDS - SINCE_MARGIN_SECONDS, now: NOW },
	{ name: "cursor-older-than-ttl", cursor: NOW - MESSAGE_TTL_SECONDS - 5_000, now: NOW },
	{ name: "cursor-ahead-of-clock", cursor: NOW + 1_000, now: NOW },
	{ name: "tiny-clock-never-negative", cursor: 5, now: 100 },
	{ name: "zero-margin", cursor: NOW - 10, now: NOW, margin: 0 },
];

const LIVENESS_RANGES: [number, number][] = [
	[0, 1],
	[0, 3],
	[10, 15],
	[120_000, 300_000],
];
const LIVENESS_DRAWS = [-2, 0, 0.1, 1 / 3, 0.5, 0.75, 0.999999, 1, 4];

function sinceVectors() {
	return {
		source: "relaySince from pkg/dg-agent/src/phone/since.ts with the listener lookback and message ttl",
		lookbackSeconds: LOOKBACK_SECONDS,
		ttlSeconds: MESSAGE_TTL_SECONDS,
		marginSeconds: SINCE_MARGIN_SECONDS,
		rows: SINCE_CASES.map((item) => ({
			name: item.name,
			cursor: item.cursor,
			now: item.now,
			...(item.margin === undefined ? {} : { margin: item.margin }),
			since: relaySince(item.cursor, item.now, LOOKBACK_SECONDS, MESSAGE_TTL_SECONDS, item.margin),
		})),
	};
}

function livenessVectors() {
	return {
		source: "livenessDelayMs from pkg/dg-agent/src/phone/listener.ts",
		rows: LIVENESS_RANGES.flatMap(([min, max]) =>
			LIVENESS_DRAWS.map((random) => ({ random, min, max, delay: livenessDelayMs(random, min, max) })),
		),
	};
}

export function relayFixtureFiles(): Record<string, string> {
	const render = (value: unknown): string => `${JSON.stringify(value, null, "\t")}\n`;
	return {
		"relay/since.json": render(sinceVectors()),
		"relay/liveness.json": render(livenessVectors()),
	};
}
