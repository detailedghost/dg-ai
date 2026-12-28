export type Rgb = { r: number; g: number; b: number };
export type Ppm = { width: number; height: number; data: Uint8Array };
export type CpuRun = { size: number; rate: number; tray: number; bar: number; compositor: number; barPid: number; compositorPid: number };
export type Budget = { tray: number; extra: number };

export const BUDGETS = {
	off: { tray: 0.1, extra: 0 },
	on: { tray: 0.3, extra: 0.5 },
	running: { tray: 0.5, extra: 1.0 },
} as const;

export function parsePpm(bytes: Uint8Array): Ppm {
	let pos = 0;
	const token = (): string => {
		while (pos < bytes.length && (bytes[pos] === 0x20 || bytes[pos] === 0x0a || bytes[pos] === 0x0d || bytes[pos] === 0x09)) pos++;
		if (bytes[pos] === 0x23) {
			while (bytes[pos] !== 0x0a) pos++;
			return token();
		}
		const start = pos;
		while (pos < bytes.length && bytes[pos] > 0x20) pos++;
		return String.fromCharCode(...bytes.subarray(start, pos));
	};
	if (token() !== "P6") throw new Error("not a binary PPM");
	const width = Number(token());
	const height = Number(token());
	if (Number(token()) !== 255) throw new Error("only 8-bit PPM is supported");
	pos++;
	return { width, height, data: bytes.subarray(pos, pos + width * height * 3) };
}

export function pixel(image: Ppm, x: number, y: number): Rgb {
	const o = (y * image.width + x) * 3;
	return { r: image.data[o], g: image.data[o + 1], b: image.data[o + 2] };
}

export function noiseMask(a: Ppm, b: Ppm, threshold = 8): Uint8Array {
	const mask = new Uint8Array(a.width * a.height);
	for (let i = 0; i < mask.length; i++) {
		const o = i * 3;
		if (Math.abs(a.data[o] - b.data[o]) > threshold || Math.abs(a.data[o + 1] - b.data[o + 1]) > threshold || Math.abs(a.data[o + 2] - b.data[o + 2]) > threshold) mask[i] = 1;
	}
	return mask;
}

export type Box = { x0: number; y0: number; x1: number; y1: number; count: number };

export function changedBox(before: Ppm, after: Ppm, mask: Uint8Array, threshold = 24): Box | null {
	let x0 = Infinity;
	let y0 = Infinity;
	let x1 = -1;
	let y1 = -1;
	let count = 0;
	for (let y = 0; y < before.height; y++) {
		for (let x = 0; x < before.width; x++) {
			const i = y * before.width + x;
			if (mask[i]) continue;
			const o = i * 3;
			const d = Math.max(Math.abs(before.data[o] - after.data[o]), Math.abs(before.data[o + 1] - after.data[o + 1]), Math.abs(before.data[o + 2] - after.data[o + 2]));
			if (d > threshold) {
				x0 = Math.min(x0, x);
				y0 = Math.min(y0, y);
				x1 = Math.max(x1, x);
				y1 = Math.max(y1, y);
				count++;
			}
		}
	}
	return count === 0 ? null : { x0, y0, x1, y1, count };
}

export function centerColor(image: Ppm, box: Box): Rgb {
	const cx = Math.floor((box.x0 + box.x1) / 2);
	const cy = Math.floor((box.y0 + box.y1) / 2);
	let r = 0;
	let g = 0;
	let b = 0;
	let n = 0;
	for (let y = cy - 1; y <= cy + 1; y++) {
		for (let x = cx - 1; x <= cx + 1; x++) {
			const p = pixel(image, x, y);
			r += p.r;
			g += p.g;
			b += p.b;
			n++;
		}
	}
	return { r: r / n, g: g / n, b: b / n };
}

export function expectedHalfRed(background: Rgb): Rgb {
	return { r: (255 + background.r) / 2, g: background.g / 2, b: background.b / 2 };
}

export function colorDistance(a: Rgb, b: Rgb): number {
	return Math.abs(a.r - b.r) + Math.abs(a.g - b.g) + Math.abs(a.b - b.b);
}

export function pickAlpha(straight: Rgb, premultiplied: Rgb, background: Rgb): "straight" | "premultiplied" | "unclear" {
	const want = expectedHalfRed(background);
	const ds = colorDistance(straight, want);
	const dp = colorDistance(premultiplied, want);
	if (Math.abs(ds - dp) < 12) return "unclear";
	return ds < dp ? "straight" : "premultiplied";
}

export function rightEdgeRun(image: Ppm, y: number, color: Rgb, tolerance = 40): number {
	let run = 0;
	for (let x = image.width - 1; x >= 0; x--) {
		if (colorDistance(pixel(image, x, y), color) > tolerance) break;
		run++;
	}
	return run;
}

export function cpuPercent(ticksBefore: number, ticksAfter: number, wallSeconds: number, clockTicks = 100): number {
	return ((ticksAfter - ticksBefore) / clockTicks / wallSeconds) * 100;
}

export function round1(value: number): number {
	return Math.round(value * 10) / 10;
}

export function insideBudget(tray: number, extra: number, budget: Budget): boolean {
	return round1(tray) <= budget.tray && round1(extra) <= budget.extra;
}

export function movingCost(run: CpuRun, stillA: CpuRun, stillB: CpuRun): number {
	const floor = Math.max(stillA.bar + stillA.compositor, stillB.bar + stillB.compositor);
	return Math.max(0, run.bar + run.compositor - floor);
}

export type SizeVerdict = {
	passesFull: boolean;
	running8: boolean;
	on4: boolean;
};

export function judgeSize(still1: CpuRun, r8: CpuRun, r4: CpuRun, still2: CpuRun): SizeVerdict {
	const running8 = insideBudget(r8.tray, movingCost(r8, still1, still2), BUDGETS.running);
	const on4 = insideBudget(r4.tray, movingCost(r4, still1, still2), BUDGETS.on);
	return { passesFull: running8 && on4, running8, on4 };
}

export type Ladder = {
	size: 64 | 48 | 32;
	rateRunning: 8 | 4 | 0;
	rateOn: 4 | 2 | 0;
};

export function stillOverBudget(still: CpuRun): boolean {
	return round1(still.tray) > BUDGETS.off.tray;
}

export function halfSpeed(still1: CpuRun, r4: CpuRun, r2: CpuRun, still2: CpuRun): { rateRunning: 4 | 0; rateOn: 2 | 0 } {
	const running4 = insideBudget(r4.tray, movingCost(r4, still1, still2), BUDGETS.running);
	const on2 = insideBudget(r2.tray, movingCost(r2, still1, still2), BUDGETS.on);
	return { rateRunning: running4 ? 4 : 0, rateOn: on2 ? 2 : 0 };
}

export function cpuLine(run: CpuRun): string {
	return `CPU: size ${run.size}, rate ${run.rate}, tray ${round1(run.tray).toFixed(1)}, bar ${round1(run.bar).toFixed(1)}, compositor ${round1(run.compositor).toFixed(1)}, bar pid ${run.barPid}, compositor pid ${run.compositorPid}`;
}

export type WindowSnapshot = { address: string; workspace: number; monitor: number; at: [number, number]; size: [number, number]; fullscreen: number; floating: boolean };

export function snapshotClients(clients: unknown): WindowSnapshot[] {
	const list = clients as Array<{ address: string; workspace: { id: number }; monitor: number; at: [number, number]; size: [number, number]; fullscreen: number; floating: boolean }>;
	return list.map((c) => ({ address: c.address, workspace: c.workspace.id, monitor: c.monitor, at: c.at, size: c.size, fullscreen: c.fullscreen, floating: c.floating }));
}

export function movedWindows(before: WindowSnapshot[], after: WindowSnapshot[]): WindowSnapshot[] {
	const now = new Map(after.map((w) => [w.address, w]));
	return before.filter((w) => {
		const n = now.get(w.address);
		return !n || n.workspace !== w.workspace || n.monitor !== w.monitor;
	});
}

export function newOutputName(before: string[], after: string[]): string | null {
	const added = after.filter((n) => !before.includes(n));
	return added.length === 1 ? added[0] : null;
}

export function activateKind(clicks: Array<[number, number]>, monitors: Array<{ x: number; y: number; width: number; height: number }>, iconCenterGlobalX: number | null): "global" | "output" | "zero" {
	if (clicks.length > 0 && clicks.every(([x, y]) => x === 0 && y === 0)) return "zero";
	if (iconCenterGlobalX === null) return "global";
	const monitor = monitors.find((m) => iconCenterGlobalX >= m.x && iconCenterGlobalX < m.x + m.width) ?? monitors[0];
	const outputLocal = iconCenterGlobalX - monitor.x;
	const avg = clicks.reduce((s, [x]) => s + x, 0) / Math.max(clicks.length, 1);
	if (monitor.x !== 0 && Math.abs(avg - outputLocal) < Math.abs(avg - iconCenterGlobalX)) return "output";
	return "global";
}

export function panelAnchor(kind: "global" | "output" | "zero", errorPx: number | null): "hint" | "corner" {
	return kind !== "zero" && errorPx !== null && errorPx <= 24 ? "hint" : "corner";
}

export function loadTooHigh(loadavg: string, limit = 2): boolean {
	return Number(loadavg.split(" ")[0]) > limit;
}

export function parsePortalValue(output: string): string | null {
	const m = /^v v u (\d+)/.exec(output.trim());
	return m ? m[1] : null;
}

export function reddishBox(before: Ppm, after: Ppm, minDiff = 30): Box | null {
	const reddish = (img: Ppm, i: number) => img.data[i * 3] - Math.max(img.data[i * 3 + 1], img.data[i * 3 + 2]) > minDiff;
	let x0 = Infinity;
	let y0 = Infinity;
	let x1 = -1;
	let y1 = -1;
	let count = 0;
	for (let y = 0; y < after.height; y++) {
		for (let x = 0; x < after.width; x++) {
			const i = y * after.width + x;
			if (reddish(after, i) && !reddish(before, i)) {
				x0 = Math.min(x0, x);
				y0 = Math.min(y0, y);
				x1 = Math.max(x1, x);
				y1 = Math.max(y1, y);
				count++;
			}
		}
	}
	return count < 4 ? null : { x0, y0, x1, y1, count };
}

export function surroundColor(image: Ppm, box: Box, gap = 4): Rgb {
	const cx = Math.floor((box.x0 + box.x1) / 2);
	const cy = Math.floor((box.y0 + box.y1) / 2);
	const points: Array<[number, number]> = [
		[box.x0 - gap, cy],
		[box.x1 + gap, cy],
		[cx, box.y0 - gap],
		[cx, box.y1 + gap],
	];
	const inside = points.filter(([x, y]) => x >= 0 && y >= 0 && x < image.width && y < image.height).map(([x, y]) => pixel(image, x, y));
	const n = Math.max(inside.length, 1);
	return { r: inside.reduce((s, p) => s + p.r, 0) / n, g: inside.reduce((s, p) => s + p.g, 0) / n, b: inside.reduce((s, p) => s + p.b, 0) / n };
}
