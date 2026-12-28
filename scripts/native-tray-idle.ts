import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export type TrayIdle = { peakRssBytes: number; pssBytes: number };

function field(text: string, name: string): number {
	const m = new RegExp(`^${name}:\\s+(\\d+) kB`, "m").exec(text);
	return m ? Number(m[1]) * 1024 : 0;
}

export async function measureTrayIdle(options: { bin: string; watcherDll: string; idleSeconds?: number; root?: string }): Promise<TrayIdle | undefined> {
	const root = mkdtempSync(join(options.root ?? process.env.TMPDIR ?? tmpdir(), "tray-idle-"));
	const children: ReturnType<typeof spawn>[] = [];
	try {
		const bus = spawn("dbus-daemon", ["--session", "--nofork", "--print-address=1"], { stdio: ["ignore", "pipe", "ignore"] });
		children.push(bus);
		const address = await new Promise<string>((resolve) => bus.stdout!.once("data", (d) => resolve(String(d).trim())));
		const env = { ...process.env, DBUS_SESSION_BUS_ADDRESS: address, HOME: join(root, "home"), DG_HOME: join(root, "dg"), DG_PORT: "0" } as Record<string, string>;
		delete env.WAYLAND_DISPLAY;
		mkdirSync(env.HOME, { recursive: true });
		const watcher = spawn("dotnet", [options.watcherDll, address], { env, stdio: ["ignore", "pipe", "ignore"] });
		children.push(watcher);
		await new Promise<void>((resolve) => watcher.stdout!.on("data", (d) => String(d).includes("watcher ready") && resolve()));
		const tray = spawn(options.bin, ["tray"], { env, stdio: ["ignore", "ignore", "pipe"] });
		children.push(tray);
		await new Promise<void>((resolve) => tray.stderr!.on("data", (d) => String(d).includes("stub ready") && resolve()));
		await Bun.sleep((options.idleSeconds ?? 30) * 1000);
		const pid = tray.pid!;
		if (!existsSync(`/proc/${pid}/status`)) return undefined;
		const status = readFileSync(`/proc/${pid}/status`, "utf8");
		const rollup = readFileSync(`/proc/${pid}/smaps_rollup`, "utf8");
		return { peakRssBytes: field(status, "VmHWM"), pssBytes: field(rollup, "Pss") };
	} finally {
		for (const child of children.reverse()) child.kill("SIGTERM");
		rmSync(root, { recursive: true, force: true });
	}
}

export function versionPeakRss(bin: string, runs: number): number {
	const script = "import resource,subprocess,sys;subprocess.run([sys.argv[1],'--version'],stdout=subprocess.DEVNULL);print(resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss)";
	const samples: number[] = [];
	for (let i = 0; i < runs; i++) samples.push(Number(spawnSync("python3", ["-I", "-c", script, bin], { encoding: "utf8" }).stdout.trim()) * 1024);
	samples.sort((a, b) => a - b);
	return samples[Math.floor(samples.length / 2)];
}

if (import.meta.main) {
	const [bin, watcherDll, baseBin] = Bun.argv.slice(2);
	if (!bin || !watcherDll) {
		console.error("usage: bun scripts/native-tray-idle.ts <dg with tray> <FakeWatcher.dll> [<baseline dg>]");
		process.exit(2);
	}
	const idle = await measureTrayIdle({ bin, watcherDll });
	console.log(idle ? `Tray idle RSS: ${idle.peakRssBytes}, PSS: ${idle.pssBytes}` : "tray-idle: the stub did not stay up");
	if (baseBin) console.log(`Version RSS delta: ${versionPeakRss(bin, 20) - versionPeakRss(baseBin, 20)}`);
}
