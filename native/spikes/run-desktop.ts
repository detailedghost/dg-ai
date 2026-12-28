#!/usr/bin/env bun
/** Runs the [desktop] steps of slice 2 of the taskbar ghost bundle in order, with no person at the machine. */
import { spawn, spawnSync, type Subprocess } from "bun";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { createInterface } from "node:readline/promises";
import {
	BUDGETS,
	activateKind,
	changedBox,
	reddishBox,
	surroundColor,
	centerColor,
	cpuLine,
	cpuPercent,
	halfSpeed,
	judgeSize,
	loadTooHigh,
	movedWindows,
	newOutputName,
	noiseMask,
	panelAnchor,
	parsePortalValue,
	parsePpm,
	pickAlpha,
	pixel,
	rightEdgeRun,
	snapshotClients,
	stillOverBudget,
	type Box,
	type CpuRun,
	type Ppm,
	type WindowSnapshot,
} from "./run-desktop-lib";

const ROOT = resolve(import.meta.dir, "../..");
const STATE_P = join(homedir(), ".local/state/ai/p");
const DEFAULT_BIN = join(STATE_P, "tg/desktop/Dg.Spikes.TrayDesktop");
const HEADLESS_SETUP_SECONDS = 90;
const SIZES = [64, 48, 32] as const;

type Step = { id: string; title: string; auto: boolean; best: number; worst: number; limit: number };

export function plan(cpuSeconds: number, headless: boolean): Step[] {
	const run = cpuSeconds + 25;
	const set = 4 * run;
	return [
		{ id: "preflight", title: "Refuse when locked, display off or load above 2; start the idle inhibitor", auto: true, best: 5, worst: 15, limit: 30 },
		{ id: "facts", title: "Graphical target, portal color-scheme and reduced-motion", auto: true, best: 5, worst: 10, limit: 30 },
		{ id: "alpha", title: "Pixmap alpha: straight and premultiplied test icon, bar screenshots", auto: true, best: 45, worst: 90, limit: 150 },
		{ id: "cpu64", title: "CPU runs at 64 px: still, 8/s, 4/s, still", auto: true, best: set, worst: set, limit: set + 120 },
		{ id: "cpu48", title: "CPU runs at 48 px (only when 64 px fails the budget)", auto: true, best: 0, worst: set, limit: set + 120 },
		{ id: "cpu32", title: "CPU runs at 32 px (only when 48 px fails the budget)", auto: true, best: 0, worst: set, limit: set + 120 },
		{ id: "cpu32half", title: "CPU run at 32 px, 2/s (only when no size passes at full speed)", auto: true, best: 0, worst: run, limit: run + 120 },
		{ id: "show", title: "Show ms cold and warm: five Activate calls over D-Bus, panel 340x300", auto: true, best: 30, worst: 60, limit: 120 },
		{ id: "gone", title: "Stub stopped: no test icon on the bar, no spike process left", auto: true, best: 10, worst: 20, limit: 60 },
		{ id: "headless", title: headless ? "Buffer scale on a temporary headless output of scale 2" : "Buffer scale on a headless output (skipped by --no-headless)", auto: headless, best: headless ? 60 : 0, worst: headless ? HEADLESS_SETUP_SECONDS : 0, limit: 180 },
	];
}

export const HAND_STEPS = [
	"Activate coords: five real left clicks on the test icon on each output (needs a click)",
	"Hint error px and Panel anchor: follow from the click coordinates (needs the clicks above)",
	"Close method: click on a window, on the empty desktop and on the bar for each candidate (needs clicks)",
	"Click passes through: a person looks at the window under the click",
	"Keyboard before click: Tab, Enter, Escape with no click first (needs keys)",
	"Pointer events and hover mark on the real panel (needs the mouse)",
	"Layer: top or overlay above a full-screen window (needs a person to full-screen a window)",
	"ItemIsMenu: left click after the property change (needs a click)",
	"Second left click on the test icon closes the panel; click on the bar closes the panel (needs clicks)",
];

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		bin: { type: "string", default: DEFAULT_BIN },
		"dry-run": { type: "boolean", default: false },
		"no-headless": { type: "boolean", default: false },
		"no-inhibit": { type: "boolean", default: false },
		"cpu-seconds": { type: "string", default: "300" },
		hand: { type: "boolean", default: false },
		selftest: { type: "boolean", default: false },
	},
	strict: true,
});

const cpuSeconds = Number(values["cpu-seconds"]);
const headlessEnabled = !values["no-headless"];

function fmt(seconds: number): string {
	const m = Math.floor(seconds / 60);
	const s = Math.round(seconds % 60);
	return m === 0 ? `${s} s` : s === 0 ? `${m} min` : `${m} min ${s} s`;
}

export function dryRun(): void {
	const steps = plan(cpuSeconds, headlessEnabled);
	const best = steps.reduce((s, x) => s + x.best, 0);
	const worst = steps.reduce((s, x) => s + x.worst, 0);
	const load = existsSync("/proc/loadavg") ? readFileSync("/proc/loadavg", "utf8").trim() : "unknown";
	console.log("DRY RUN: nothing is created, started, changed or removed.");
	console.log(`out folder: ${values.out ?? "(required for a live run)"}`);
	console.log(`binary: ${values.bin}`);
	console.log(`load now: ${load} (a live run refuses above 2.0 for the one-minute value)`);
	console.log("");
	for (const [i, step] of steps.entries()) {
		const est = step.best === step.worst ? fmt(step.worst) : `${fmt(step.best)} to ${fmt(step.worst)}`;
		console.log(`${String(i + 1).padStart(2)}. [${step.auto ? "auto" : "skipped"}] ${step.title} - ${est}, limit ${fmt(step.limit)}`);
	}
	console.log("");
	console.log(`total: ${fmt(best)} when 64 px passes, at most ${fmt(worst)}`);
	console.log("");
	console.log("changes on the live desktop while it runs, all undone at the end, also on Ctrl+C or a failure:");
	console.log("  - one test icon (StatusNotifierItem) on the real session bus; the live waybar tray shows it");
	console.log("  - layer-shell test panels (340x300) and a transparent full-screen backdrop for under a second each");
	console.log("  - an idle inhibitor (systemd-inhibit) so the screen does not lock or sleep; skip with --no-inhibit");
	if (headlessEnabled) console.log("  - one headless output of scale 2 (hyprctl output create headless, keyword monitor), removed again; the live waybar adds a bar on it while it exists");
	console.log("  - never: the waybar config, the custom/dg module and its scripts, a waybar restart, the dg daemon, any config file");
	console.log("");
	console.log("needs a real hand (no wlrctl, ydotool or wtype installed; run again with --hand):");
	for (const h of HAND_STEPS) console.log(`  - ${h}`);
}

if (values["dry-run"]) {
	dryRun();
	process.exit(0);
}

type Undo = { name: string; run: () => void | Promise<void> };

const undo: Undo[] = [];
const children = new Set<Subprocess>();
let finishing = false;

async function cleanup(reason: string): Promise<void> {
	if (finishing) return;
	finishing = true;
	for (const child of children) {
		try {
			child.kill("SIGTERM");
		} catch {}
	}
	await Bun.sleep(300);
	for (const child of children) {
		try {
			if (child.exitCode === null) child.kill("SIGKILL");
		} catch {}
	}
	while (undo.length > 0) {
		const item = undo.pop()!;
		try {
			await item.run();
			console.error(`restored: ${item.name}`);
		} catch (error) {
			console.error(`RESTORE FAILED: ${item.name}: ${error}`);
		}
	}
	console.error(`cleanup done (${reason})`);
}

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
	process.on(signal, () => {
		void cleanup(signal).then(() => process.exit(130));
	});
}

function run(cmd: string[], opts: { timeout?: number; input?: string } = {}): { out: string; code: number } {
	const result = spawnSync(cmd, { timeout: (opts.timeout ?? 20) * 1000, stdin: opts.input ? Buffer.from(opts.input) : undefined });
	return { out: result.stdout?.toString() ?? "", code: result.exitCode ?? 1 };
}

function hypr<T>(...args: string[]): T {
	return JSON.parse(run(["hyprctl", "-j", ...args]).out) as T;
}

function ticks(pid: number): number {
	const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
	const rest = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
	return Number(rest[11]) + Number(rest[12]);
}

function pidOf(name: string): number {
	const out = run(["pgrep", "-x", name]).out.trim().split("\n")[0];
	return Number(out);
}

function sessionState(): { locked: boolean; dpmsOff: boolean } {
	const id = process.env.XDG_SESSION_ID ?? "";
	const locked = /LockedHint=yes/.test(run(["loginctl", "show-session", id, "-p", "LockedHint"]).out) || run(["pgrep", "-x", "hyprlock"]).code === 0 || run(["pgrep", "-x", "swaylock"]).code === 0;
	const monitors = hypr<Array<{ dpmsStatus: boolean }>>("monitors");
	return { locked, dpmsOff: monitors.some((m) => !m.dpmsStatus) };
}

function activeWorkspace(): number {
	return hypr<{ id: number }>("activeworkspace").id;
}

type Ctx = {
	out: string;
	tmp: string;
	lines: string[];
	steps: Array<{ id: string; state: string; note?: string; seconds: number }>;
	bin: string;
	barPid: number;
	compositorPid: number;
	barBox: { x: number; y: number; w: number; h: number };
	cpu: CpuRun[];
	stopped: string | null;
};

function result(ctx: Ctx, line: string): void {
	ctx.lines.push(line);
	appendFileSync(join(ctx.out, "results-desktop.txt"), line + "\n");
	console.log(line);
}

function stubEnv(ctx: Ctx): Record<string, string> {
	const env = { ...process.env } as Record<string, string>;
	env.HOME = join(ctx.tmp, "home");
	env.DG_HOME = join(ctx.tmp, "dg");
	env.DG_PORT = "0";
	delete env.DG_TOKEN;
	return env;
}

async function startStub(ctx: Ctx, step: string, args: string[], env: Record<string, string> = stubEnv(ctx)): Promise<{ proc: Subprocess; log: string; pid: number; bus: string }> {
	const log = join(ctx.out, "raw", step, `${args[0]}-${Date.now()}.log`);
	mkdirSync(join(ctx.out, "raw", step), { recursive: true });
	const proc = spawn([ctx.bin, ...args, "--log", log], { env, stdout: "ignore", stderr: "ignore", stdin: "ignore" });
	children.add(proc);
	const deadline = Date.now() + 20000;
	while (Date.now() < deadline) {
		if (existsSync(log)) {
			const text = readFileSync(log, "utf8");
			const m = /ready pid (\d+)(?: bus (\S+))?/.exec(text);
			if (m) return { proc, log, pid: Number(m[1]), bus: m[2] ?? "" };
		}
		if (proc.exitCode !== null) throw new Error(`${args[0]} exited with ${proc.exitCode} before it was ready`);
		await Bun.sleep(100);
	}
	throw new Error(`${args[0]} was not ready in 20 s`);
}

async function stopStub(proc: Subprocess): Promise<void> {
	proc.kill("SIGTERM");
	const deadline = Date.now() + 5000;
	while (proc.exitCode === null && Date.now() < deadline) await Bun.sleep(50);
	if (proc.exitCode === null) proc.kill("SIGKILL");
	children.delete(proc);
}

function grab(region: { x: number; y: number; w: number; h: number }, output?: string): Ppm {
	const args = ["grim", "-t", "ppm", "-g", `${region.x},${region.y} ${region.w}x${region.h}`];
	if (output) args.push("-o", output);
	args.push("-");
	const result = spawnSync(args, { timeout: 15000 });
	if (result.exitCode !== 0) throw new Error("grim failed");
	return parsePpm(new Uint8Array(result.stdout));
}

function grabOutput(output: string): Ppm {
	const result = spawnSync(["grim", "-t", "ppm", "-o", output, "-"], { timeout: 20000 });
	if (result.exitCode !== 0) throw new Error("grim failed");
	return parsePpm(new Uint8Array(result.stdout));
}

async function measureRun(ctx: Ctx, size: number, rate: number): Promise<CpuRun> {
	const stub = await startStub(ctx, `cpu${size}`, ["icon", "--size", String(size), "--rate", String(rate), "--seconds", String(cpuSeconds + 120)]);
	const guard = { workspace: activeWorkspace(), state: sessionState() };
	await Bun.sleep(1500);
	const t0 = performance.now();
	const before = { tray: ticks(stub.pid), bar: ticks(ctx.barPid), comp: ticks(ctx.compositorPid) };
	await Bun.sleep(cpuSeconds * 1000);
	const wall = (performance.now() - t0) / 1000;
	const after = { tray: ticks(stub.pid), bar: ticks(ctx.barPid), comp: ticks(ctx.compositorPid) };
	const now = { workspace: activeWorkspace(), state: sessionState() };
	await stopStub(stub.proc);
	if (now.workspace !== guard.workspace || now.state.locked || now.state.dpmsOff) throw new Error(`run invalid: workspace ${guard.workspace} to ${now.workspace}, locked ${now.state.locked}, display off ${now.state.dpmsOff}`);
	const runRow: CpuRun = {
		size,
		rate,
		tray: cpuPercent(before.tray, after.tray, wall),
		bar: cpuPercent(before.bar, after.bar, wall),
		compositor: cpuPercent(before.comp, after.comp, wall),
		barPid: ctx.barPid,
		compositorPid: ctx.compositorPid,
	};
	writeFileSync(join(ctx.out, "raw", `cpu${size}`, `run-${rate}-${Date.now()}.json`), JSON.stringify({ before, after, wall, load: readFileSync("/proc/loadavg", "utf8") }));
	ctx.cpu.push(runRow);
	result(ctx, cpuLine(runRow));
	return runRow;
}

async function main(out: string): Promise<void> {
	mkdirSync(join(out, "raw"), { recursive: true });
	const stateRoot = STATE_P;
	const tmp = mkdtempSync(join(stateRoot, "td"));
	undo.push({ name: `remove temp folder ${tmp}`, run: () => rmSync(tmp, { recursive: true, force: true }) });
	mkdirSync(join(tmp, "home"), { recursive: true });
	const ctx: Ctx = { out, tmp, lines: [], steps: [], bin: resolve(values.bin!), barPid: 0, compositorPid: 0, barBox: { x: 0, y: 0, w: 0, h: 0 }, cpu: [], stopped: null };
	let exitCode = 0;
	try {
		if (values.selftest) {
			const marker = join(tmp, "marker");
			writeFileSync(marker, "x");
			undo.push({ name: "remove the selftest marker", run: () => rmSync(marker, { force: true }) });
			const sleeper = spawn(["sleep", "300"], { stdout: "ignore", stderr: "ignore" });
			children.add(sleeper);
			console.log(`selftest ready ${sleeper.pid} ${marker}`);
			await Bun.sleep(300000);
			return;
		}
		await step(ctx, "preflight", preflight);
		if (values.hand) {
			await handSession(ctx);
		} else {
			await step(ctx, "facts", facts);
			await step(ctx, "alpha", alpha);
			await cpuLadder(ctx);
			if (!ctx.stopped) {
				await step(ctx, "show", showTimes);
				await step(ctx, "gone", gone);
				if (headlessEnabled) await step(ctx, "headless", headless);
			}
			if (ctx.stopped?.startsWith("S-")) result(ctx, `Spike: stop ${ctx.stopped}`);
			else if (ctx.stopped) console.error(`run stopped, no result line written: ${ctx.stopped}`);
		}
	} catch (error) {
		console.error(`FAILED: ${error}`);
		exitCode = 1;
	} finally {
		await cleanup(exitCode === 0 ? "end" : "failure");
		writeFileSync(join(out, "steps.json"), JSON.stringify(ctx.steps, null, 2));
		console.log("");
		console.log("steps:");
		for (const s of ctx.steps) console.log(`  ${s.state.padEnd(8)} ${s.id}${s.note ? ` - ${s.note}` : ""}`);
		console.log("");
		console.log("needs a real hand (run again with --hand):");
		for (const h of HAND_STEPS) console.log(`  - ${h}`);
	}
	process.exit(exitCode);
}

async function step(ctx: Ctx, id: string, fn: (ctx: Ctx) => Promise<string | void>): Promise<void> {
	const spec = plan(cpuSeconds, headlessEnabled).find((s) => s.id === id)!;
	const started = Date.now();
	const timer = setTimeout(() => {
		console.error(`step ${id} passed its limit of ${spec.limit} s`);
		void cleanup(`limit of ${id}`).then(() => process.exit(124));
	}, spec.limit * 1000);
	try {
		const note = await fn(ctx);
		ctx.steps.push({ id, state: "done", note: note ?? undefined, seconds: (Date.now() - started) / 1000 });
	} catch (error) {
		ctx.steps.push({ id, state: "failed", note: String(error), seconds: (Date.now() - started) / 1000 });
		throw error;
	} finally {
		clearTimeout(timer);
	}
}

async function preflight(ctx: Ctx): Promise<string> {
	if (!process.env.WAYLAND_DISPLAY || !process.env.HYPRLAND_INSTANCE_SIGNATURE) throw new Error("no Hyprland Wayland session in this environment");
	if (!existsSync(ctx.bin)) throw new Error(`desktop binary missing: ${ctx.bin}`);
	for (const tool of ["hyprctl", "grim", "busctl", "systemctl", "loginctl", "systemd-inhibit"]) if (run(["which", tool]).code !== 0) throw new Error(`${tool} is not installed`);
	const state = sessionState();
	if (state.locked) throw new Error("the session is locked");
	if (state.dpmsOff) throw new Error("a display is off");
	const load = readFileSync("/proc/loadavg", "utf8");
	if (loadTooHigh(load)) throw new Error(`one-minute load ${load.split(" ")[0]} is above 2`);
	if (!values["no-inhibit"]) {
		const inhibitor = spawn(["systemd-inhibit", "--what=idle:sleep", "--who=dg tray spike", "--why=CPU measurement of the test icon", "--mode=block", "sleep", "7200"], { stdout: "ignore", stderr: "ignore" });
		children.add(inhibitor);
		undo.push({ name: "release idle inhibitor", run: () => void inhibitor.kill("SIGTERM") });
	}
	ctx.compositorPid = pidOf("Hyprland");
	const layers = hypr<Record<string, { levels: Record<string, Array<{ namespace: string; x: number; y: number; w: number; h: number; pid: number }>> }>>("layers");
	const bars = Object.values(layers).flatMap((o) => Object.values(o.levels).flat()).filter((l) => l.namespace === "waybar");
	if (bars.length === 0) throw new Error("no waybar layer found");
	ctx.barPid = bars[0].pid;
	ctx.barBox = { x: bars[0].x, y: bars[0].y, w: bars[0].w, h: bars[0].h };
	if (!ctx.barPid || !ctx.compositorPid) throw new Error("bar or compositor pid not found");
	return `bar pid ${ctx.barPid}, compositor pid ${ctx.compositorPid}, load ${load.split(" ")[0]}`;
}

async function facts(ctx: Ctx): Promise<string> {
	const active = run(["systemctl", "--user", "is-active", "graphical-session.target"]).out.trim();
	result(ctx, `Graphical target: ${active === "active" ? "active" : "inactive"}`);
	const read = (key: string) => {
		const r = run(["busctl", "--user", "call", "org.freedesktop.portal.Desktop", "/org/freedesktop/portal/desktop", "org.freedesktop.portal.Settings", "Read", "ss", "org.freedesktop.appearance", key]);
		return r.code === 0 ? parsePortalValue(r.out) : null;
	};
	const scheme = read("color-scheme");
	const motion = read("reduced-motion");
	const answered = run(["busctl", "--user", "status", "org.freedesktop.portal.Desktop"]).code === 0;
	result(ctx, !answered && scheme === null && motion === null ? "Desktop prefs source: none" : `Desktop prefs source: portal, color-scheme ${scheme ?? "none"}, reduced-motion ${motion ?? "none"}`);
	return `target ${active}`;
}

async function alpha(ctx: Ctx): Promise<string> {
	const region = ctx.barBox;
	const baseline = grab(region);
	const measured: Record<string, { color: ReturnType<typeof centerColor>; box: Box | null; background: ReturnType<typeof surroundColor> }> = {};
	for (const kind of ["straight", "premultiplied"]) {
		const stub = await startStub(ctx, "alpha", ["alpha", "--kind", kind, "--seconds", "40"]);
		await Bun.sleep(2500);
		const shot = grab(region);
		const box = reddishBox(baseline, shot);
		measured[kind] = box ? { color: centerColor(shot, box), box, background: surroundColor(shot, box) } : { color: { r: 0, g: 0, b: 0 }, box: null, background: { r: 0, g: 0, b: 0 } };
		writeFileSync(join(ctx.out, "raw", "alpha", `${kind}.json`), JSON.stringify(measured[kind]));
		await stopStub(stub.proc);
		await Bun.sleep(1500);
	}
	if (!measured.straight.box || !measured.premultiplied.box) {
		ctx.steps.push({ id: "alpha-icon", state: "blocked", note: "no red square found in the bar crop; the bar may have no tray module", seconds: 0 });
		return "icon not found in the bar crop";
	}
	const pick = pickAlpha(measured.straight.color, measured.premultiplied.color, measured.straight.background);
	if (pick === "unclear") return "unclear: straight and premultiplied icons look the same in the crop";
	result(ctx, `Pixmap alpha: ${pick}`);
	return pick;
}

async function cpuLadder(ctx: Ctx): Promise<void> {
	const plan64 = (size: number) => [0, 8, 4, 0].map((rate) => ({ size, rate }));
	let selected: { size: number; verdict: ReturnType<typeof judgeSize> } | null = null;
	let lastSet: CpuRun[] = [];
	for (const size of SIZES) {
		const stepId = size === 64 ? "cpu64" : size === 48 ? "cpu48" : "cpu32";
		const runs: CpuRun[] = [];
		try {
			await step(ctx, stepId, async () => {
				for (const { size: s, rate } of plan64(size)) runs.push(await measureRun(ctx, s, rate));
				return `size ${size}`;
			});
		} catch (error) {
			ctx.stopped = ctx.stopped ?? `run-invalid ${error}`;
			return;
		}
		lastSet = runs;
		const [still1, r8, r4, still2] = runs;
		if (stillOverBudget(still1) || stillOverBudget(still2)) {
			ctx.stopped = `S-3 (still run tray ${still1.tray.toFixed(1)} and ${still2.tray.toFixed(1)} against ${BUDGETS.off.tray})`;
			return;
		}
		const verdict = judgeSize(still1, r8, r4, still2);
		if (verdict.passesFull) {
			selected = { size, verdict };
			break;
		}
	}
	if (selected) {
		result(ctx, `Icon size: ${selected.size}`);
		result(ctx, "Rate running: 8");
		result(ctx, "Rate on: 4");
		return;
	}
	let half = { rateRunning: 0 as 4 | 0, rateOn: 0 as 2 | 0 };
	await step(ctx, "cpu32half", async () => {
		const r2 = await measureRun(ctx, 32, 2);
		const [still1, , r4, still2] = lastSet;
		half = halfSpeed(still1, r4, r2, still2);
		return `running ${half.rateRunning}, on ${half.rateOn}`;
	});
	const bothZero = half.rateRunning === 0 && half.rateOn === 0;
	result(ctx, `Icon size: ${bothZero ? 64 : 32}`);
	result(ctx, `Rate running: ${half.rateRunning}`);
	result(ctx, `Rate on: ${half.rateOn === 0 ? 0 : 2}`);
}

async function showTimes(ctx: Ctx): Promise<string> {
	const stub = await startStub(ctx, "show", ["show-time", "--auto-close-ms", "400", "--seconds", "40", "--keyboard", "on_demand", "--layer", "top"]);
	for (let i = 0; i < 5; i++) {
		const call = run(["busctl", "--user", "call", stub.bus, "/StatusNotifierItem", "org.kde.StatusNotifierItem", "Activate", "ii", "0", "0"]);
		if (call.code !== 0) throw new Error("busctl Activate failed");
		await Bun.sleep(1800);
	}
	const text = readFileSync(stub.log, "utf8");
	await stopStub(stub.proc);
	const shows = [...text.matchAll(/SHOW (\d+) ([\d.]+)/g)].map((m) => Number(m[2]));
	if (shows.length < 5) throw new Error(`only ${shows.length} shows were timed`);
	result(ctx, `Show ms cold: ${Math.round(shows[0])}`);
	result(ctx, `Show ms warm: ${Math.round(shows[4])}`);
	const entered = /keyboard enter panel/.test(text);
	writeFileSync(join(ctx.out, "raw", "show", "hints.json"), JSON.stringify({ keyboardEnterAtMap: entered, note: "Show ms is measured from the Activate callback of the stub, so the D-Bus hop and the bar click are not in it" }));
	return `cold ${Math.round(shows[0])} warm ${Math.round(shows[4])}, keyboard enter at map: ${entered}`;
}

async function headless(ctx: Ctx): Promise<string> {
	const beforeClients = snapshotClients(hypr("clients"));
	const beforeWs = hypr<unknown>("workspaces");
	const beforeActive = activeWorkspace();
	const beforeNames = hypr<Array<{ name: string }>>("monitors").map((m) => m.name);
	writeFileSync(join(ctx.out, "raw", "headless-before.json"), JSON.stringify({ clients: beforeClients, workspaces: beforeWs, active: beforeActive, monitors: beforeNames }));
	let created: string | null = null;
	undo.push({
		name: "remove the headless output and move windows back",
		run: async () => {
			const names = hypr<Array<{ name: string }>>("monitors").map((m) => m.name);
			const target = created ?? newOutputName(beforeNames, names);
			if (target) run(["hyprctl", "output", "remove", target]);
			await Bun.sleep(800);
			const moved = movedWindows(beforeClients, snapshotClients(hypr("clients")));
			for (const w of moved) run(["hyprctl", "dispatch", "movetoworkspacesilent", `${w.workspace},address:${w.address}`]);
			if (activeWorkspace() !== beforeActive) run(["hyprctl", "dispatch", "workspace", String(beforeActive)]);
			const still = movedWindows(beforeClients, snapshotClients(hypr("clients")));
			writeFileSync(join(ctx.out, "raw", "headless-after.json"), JSON.stringify({ moved, stillMoved: still, monitors: hypr<Array<{ name: string }>>("monitors").map((m) => m.name) }));
			if (moved.length > 0) console.error(`windows that were moved by the output and put back: ${moved.map((w) => w.address).join(", ")}`);
		},
	});
	run(["hyprctl", "output", "create", "headless"]);
	await Bun.sleep(1200);
	const afterNames = hypr<Array<{ name: string }>>("monitors").map((m) => m.name);
	created = newOutputName(beforeNames, afterNames);
	if (!created) throw new Error("could not tell which output was created");
	run(["hyprctl", "keyword", "monitor", `${created},1280x720@60,auto-right,2`]);
	await Bun.sleep(1500);
	const info = hypr<Array<{ name: string; scale: number; width: number; height: number }>>("monitors").find((m) => m.name === created);
	if (!info || info.scale !== 2) {
		result(ctx, `Buffer scale: output scale was ${info?.scale ?? "missing"} and not 2`);
		return "scale 2 not applied";
	}
	const stub = await startStub(ctx, "headless", ["panel", "--open-now", "--output", created, "--close", "none", "--keyboard", "none", "--seconds", "20"]);
	await Bun.sleep(3000);
	const shot = grabOutput(created);
	const text = readFileSync(stub.log, "utf8");
	await stopStub(stub.proc);
	const run4 = rightEdgeRun(shot, Math.floor(shot.height / 2), { r: 232, g: 232, b: 232 });
	writeFileSync(join(ctx.out, "raw", "headless", "border.json"), JSON.stringify({ rightEdgeRun: run4, width: shot.width, height: shot.height, log: text.split("\n").filter((l) => /scale|border/.test(l)) }));
	result(ctx, run4 === 4 ? "Buffer scale: ok" : `Buffer scale: border measured ${run4} device pixels, expected 4`);
	return `border ${run4} device px on ${created}`;
}

async function gone(ctx: Ctx): Promise<string> {
	const region = ctx.barBox;
	const before = grab(region);
	await Bun.sleep(1500);
	const noisy = noiseMask(before, grab(region));
	const stub = await startStub(ctx, "gone", ["icon", "--size", "64", "--rate", "0", "--seconds", "30"]);
	await Bun.sleep(2000);
	const withIcon = grab(region);
	await stopStub(stub.proc);
	await Bun.sleep(2000);
	const afterStop = grab(region);
	const leftoverBox = changedBox(before, afterStop, noisy);
	const leftover = leftoverBox && leftoverBox.count > 300 ? leftoverBox : null;
	const stubAlive = (() => {
		try {
			process.kill(stub.pid, 0);
			return true;
		} catch {
			return false;
		}
	})();
	const appeared = changedBox(before, withIcon, noisy) !== null;
	const verdict = !stubAlive && leftover === null;
	ctx.steps.push({ id: "gone-detail", state: verdict ? "done" : "failed", note: `icon appeared ${appeared}, stub alive ${stubAlive}, bar differs after stop ${leftover !== null}`, seconds: 0 });
	return verdict ? "icon removed, no spike process left" : "FAULT: icon or process left";
}

async function handSession(ctx: Ctx): Promise<void> {
	const rl = createInterface({ input: process.stdin, output: process.stdout });
	const ask = async (q: string) => (await rl.question(`${q} `)).trim();
	console.log("Hand session: a person sits at the desktop. Each part starts the test icon; follow the instruction, then answer.");
	const monitors = hypr<Array<{ x: number; y: number; width: number; height: number; name: string }>>("monitors");

	let stub = await startStub(ctx, "hand-coords", ["panel", "--seconds", "120", "--close", "backdrop"]);
	console.log("1. Left-click the test icon 5 times on each output. Close the panel between clicks. 120 seconds.");
	await Bun.sleep(120000);
	const clicks = [...readFileSync(stub.log, "utf8").matchAll(/activate (-?\d+) (-?\d+)/g)].map((m) => [Number(m[1]), Number(m[2])] as [number, number]);
	await stopStub(stub.proc);
	const iconX = Number(await ask("Icon center x in global logical pixels (grim -g crop of the bar, or 'skip'):")) || null;
	const kind = activateKind(clicks, monitors, iconX);
	result(ctx, `Activate coords: ${kind}`);
	const avgX = clicks.length ? clicks.reduce((s, c) => s + c[0], 0) / clicks.length : 0;
	const errorPx = kind === "zero" || iconX === null ? null : Math.round(Math.abs(avgX - iconX));
	result(ctx, `Hint error px: ${errorPx === null ? "none" : errorPx}`);
	result(ctx, `Panel anchor: ${panelAnchor(kind, errorPx)}`);

	for (const method of ["focus", "backdrop"] as const) {
		stub = await startStub(ctx, `hand-close-${method}`, ["panel", "--seconds", "150", "--close", method, "--keyboard", "on_demand"]);
		console.log(`3. Close method ${method}: open the panel and close it by a click on a window, again by a click on the empty desktop, again by a click on the bar. 150 seconds.`);
		await Bun.sleep(150000);
		const text = readFileSync(stub.log, "utf8");
		await stopStub(stub.proc);
		const closes = (text.match(/close by (focus loss|backdrop press)/g) ?? []).length;
		console.log(`   closes logged: ${closes}`);
		if (closes >= 3) {
			result(ctx, `Close method: ${method}`);
			const pass = await ask("Did the click also reach the window under it? (y/n)");
			result(ctx, `Click passes through: ${pass.startsWith("y") ? "yes" : "no"}`);
			break;
		}
	}

	for (const mode of ["on_demand", "exclusive"] as const) {
		stub = await startStub(ctx, `hand-keys-${mode}`, ["panel", "--seconds", "60", "--keyboard", mode, "--close", "backdrop"]);
		console.log(`5. Keyboard ${mode}: open the panel, do not click it, press Tab, Enter, Escape. 60 seconds.`);
		await Bun.sleep(60000);
		const text = readFileSync(stub.log, "utf8");
		await stopStub(stub.proc);
		if (/key 15 press/.test(text) && /key 28 press/.test(text) && /key 1 press/.test(text)) {
			result(ctx, `Keyboard before click: ${mode}${mode === "exclusive" ? " (typing in other windows is blocked while the panel is open)" : ""}`);
			break;
		}
		if (mode === "exclusive") result(ctx, "Keyboard before click: none");
	}

	stub = await startStub(ctx, "hand-itemismenu", ["itemismenu", "--seconds", "60", "--flip-after", "5"]);
	console.log("8. ItemIsMenu: wait 6 seconds, then left-click the test icon once. 60 seconds.");
	await Bun.sleep(60000);
	const text = readFileSync(stub.log, "utf8");
	await stopStub(stub.proc);
	result(ctx, `ItemIsMenu: ${/AboutToShow|Event/.test(text) ? "reread" : "reregister"}`);

	const layer = await ask("Layer: full-screen a window, click the icon with --layer top; is the panel visible above it? (y/n)");
	result(ctx, `Layer: ${layer.startsWith("y") ? "top" : "overlay"}`);
	rl.close();
}

if (import.meta.main) {
	if (!values.out) {
		console.error("run-desktop: --out <folder> is required");
		process.exit(2);
	}
	if (!values.hand && cpuSeconds < 300) {
		console.error("run-desktop: --cpu-seconds below 300 does not give a valid CPU line");
		process.exit(2);
	}
	await main(resolve(values.out));
}
