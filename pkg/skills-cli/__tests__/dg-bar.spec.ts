import { afterEach, describe, expect, test } from "bun:test";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = join(import.meta.dir, "..", "dg-bar.sh");
const TOOLS = ["timeout", "sed", "awk", "grep", "tr", "mktemp", "rm", "cat", "tail", "head", "sleep", "mkdir", "cp", "sh"];
const STATUS_JSON = '{\n  "daemon": "dg-daemon",\n  "version": "9.20.3",\n  "boundPort": 47823\n}\n';
const NO_DAEMON = "dg daemon: no live daemon\n";
const NO_JOBS = "no jobs — add one with `dg job add`\n";
const HUNG = "dg daemon (pid 4242) does not answer — run dg daemon stop --force\n";
const JOB_A = "build  every 5m  enabled  running  pid 311  restarts 0\n";
const JOB_B = "sync  cron \"0 * * * *\"  enabled  stopped  restarts 1\n";

const FAKE_DG = `#!/bin/sh
key=$(printf '%s_' "$@")
key=\${key%_}
printf '%s\\n' "$*" >>"$FAKE_DG/calls"
base=$key
[ "$key" = "job_list_--json" ] && [ ! -f "$FAKE_DG/$key.out" ] && base=job_list
[ -f "$FAKE_DG/$base.sleep" ] && exec sleep "$(cat "$FAKE_DG/$base.sleep")"
if [ "$base" != "$key" ]; then
	n=0
	[ -f "$FAKE_DG/$base.out" ] && n=$(grep -vc '^no jobs' "$FAKE_DG/$base.out")
	printf '{"jobs":['
	i=0
	while [ "$i" -lt "$n" ]; do
		[ "$i" -eq 0 ] || printf ','
		printf '{"name":"j%s"}' "$i"
		i=$((i + 1))
	done
	printf ']}\\n'
else
	[ -f "$FAKE_DG/$key.out" ] && cat "$FAKE_DG/$key.out"
fi
[ -f "$FAKE_DG/$base.err" ] && cat "$FAKE_DG/$base.err" >&2
rc=0
[ -f "$FAKE_DG/$base.rc" ] && rc=$(cat "$FAKE_DG/$base.rc")
exit "$rc"
`;

const SETTINGS_URL = "http://127.0.0.1:47823/settings#code=fixture-code-1";

const FAKE_OPEN = `#!/bin/sh
printf '%s\\n' "$@" >>"$FAKE_DG/opened"
[ ! -f "$FAKE_DG/open.sleep" ] || sleep "$(cat "$FAKE_DG/open.sleep")"
[ ! -f "$FAKE_DG/open.rc" ] || exit "$(cat "$FAKE_DG/open.rc")"
`;

const FAKE_MENU = `#!/bin/sh
{ printf '@@ %s\\n' "$*"; cat; } >>"$FAKE_DG/menu.log"
[ -f "$FAKE_DG/pick" ] && cat "$FAKE_DG/pick" && exit 0
exit 1
`;

type Result = { code: number; stdout: string; stderr: string; ms: number };
type Rig = {
	root: string;
	dir: string;
	bin: string;
	env: Record<string, string>;
	set: (key: string, body: string) => void;
	calls: () => string[];
	menus: () => string[][];
	opened: () => string[];
	run: (...args: string[]) => Result;
};

const roots: string[] = [];

async function waitFor(ready: () => boolean): Promise<void> {
	const end = performance.now() + 4000;
	while (!ready() && performance.now() < end) await Bun.sleep(10);
}

function resolveTool(name: string): string | null {
	return Bun.which(name);
}

const HAS_TOOLS = TOOLS.every((tool) => resolveTool(tool) !== null);

function rig(options: { dg?: boolean; menu?: "env" | "dmenu" | "none" } = {}): Rig {
	const root = mkdtempSync(join(tmpdir(), "dg-bar-"));
	roots.push(root);
	const dir = join(root, "fake");
	const bin = join(root, "bin");
	mkdirSync(dir);
	mkdirSync(bin);
	for (const tool of TOOLS) symlinkSync(resolveTool(tool) as string, join(bin, tool));
	const put = (path: string, body: string): void => {
		writeFileSync(path, body);
		chmodSync(path, 0o755);
	};
	if (options.dg !== false) put(join(bin, "dg"), FAKE_DG);
	const menu = options.menu ?? "env";
	if (menu === "dmenu") put(join(bin, "dmenu"), FAKE_MENU);
	if (menu === "env") put(join(root, "menu"), FAKE_MENU);
	put(join(root, "open"), FAKE_OPEN);
	const home = join(root, "home");
	mkdirSync(home);
	const env: Record<string, string> = {
		PATH: bin,
		HOME: home,
		TMPDIR: root,
		FAKE_DG: dir,
		DG_BAR_TIMEOUT: "1",
		DG_BAR_OPEN: join(root, "open"),
	};
	if (menu === "env") env.DG_BAR_MENU = join(root, "menu");
	const set = (key: string, body: string): void => writeFileSync(join(dir, key), body);
	const read = (name: string): string => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8") : "");
	return {
		root,
		dir,
		bin,
		env,
		set,
		calls: () => read("calls").split("\n").filter(Boolean),
		opened: () => read("opened").split("\n").filter(Boolean),
		menus: () =>
			read("menu.log")
				.split("@@ ")
				.slice(1)
				.map((chunk) => chunk.split("\n").slice(1).filter(Boolean)),
		run(...args) {
			const start = performance.now();
			const out = Bun.spawnSync(["/bin/sh", SCRIPT, ...args], { env, stdin: "ignore" });
			return {
				code: out.exitCode ?? -1,
				stdout: out.stdout.toString(),
				stderr: out.stderr.toString(),
				ms: performance.now() - start,
			};
		},
	};
}

afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const posix = describe.skipIf(process.platform === "win32" || !HAS_TOOLS);

posix("dg-bar.sh label (polybar)", () => {
	test("prints on with the job count and runs status then job list", () => {
		const r = rig();
		r.set("daemon_status.out", STATUS_JSON);
		r.set("job_list.out", JOB_A + JOB_B);
		const out = r.run("label");
		expect(out.stdout).toBe("dg on 2\n");
		expect(out.code).toBe(0);
		expect(r.calls()).toEqual(["daemon status", "job list --json"]);
	});

	test("counts job records, not lines, when a source path holds a newline", () => {
		const r = rig();
		r.set("daemon_status.out", STATUS_JSON);
		r.set("job_list.out", `${JOB_A.trim()}  /srv/a\nb)\n${JOB_B}`);
		r.set("job_list_--json.out", '{"jobs":[{"name":"build","path":"/srv/a\\nb"},{"name":"sync,\\"name\\":"}]}\n');
		expect(r.run("label").stdout).toBe("dg on 2\n");
		const { json } = waybar(r);
		expect(json.text).toBe("2");
	});

	test("counts zero jobs when the list says there are none", () => {
		const r = rig();
		r.set("daemon_status.out", STATUS_JSON);
		r.set("job_list.out", NO_JOBS);
		expect(r.run("label").stdout).toBe("dg on 0\n");
	});

	test("shows a question mark when the job list fails", () => {
		const r = rig();
		r.set("daemon_status.out", STATUS_JSON);
		r.set("job_list.rc", "1");
		r.set("job_list.err", "dg home: default; daemon: x\ndg daemon: boom\n");
		const out = r.run("label");
		expect(out.stdout).toBe("dg on ?\n");
		expect(out.code).toBe(0);
	});

	test.each([
		["no live daemon", NO_DAEMON],
		["a stale pid file", "dg daemon: no live daemon (stale pid file removed)\n"],
	])("prints off with exit 0 for %s and starts one dg process", (_name, text) => {
		const r = rig();
		r.set("daemon_status.out", text);
		const out = r.run("label");
		expect(out.stdout).toBe("dg off\n");
		expect(out.code).toBe(0);
		expect(r.calls()).toEqual(["daemon status"]);
	});

	test("prints stuck with exit 1 for a daemon that does not answer, and skips the job list", () => {
		const r = rig();
		r.set("daemon_status.out", HUNG);
		const out = r.run("label");
		expect(out.stdout).toBe("dg stuck\n");
		expect(out.code).toBe(1);
		expect(r.calls()).toEqual(["daemon status"]);
	});

	test("prints stuck when status exits non-zero", () => {
		const r = rig();
		r.set("daemon_status.rc", "1");
		r.set("daemon_status.err", "boom\n");
		const out = r.run("label");
		expect(out.stdout).toBe("dg stuck\n");
		expect(out.code).toBe(1);
	});

	test("prints stuck within the timeout when status hangs", () => {
		const r = rig();
		r.set("daemon_status.sleep", "30");
		const out = r.run("label");
		expect(out.stdout).toBe("dg stuck\n");
		expect(out.code).toBe(1);
		expect(out.ms).toBeLessThan(4000);
	});

	test("prints on with a question mark when the job list hangs", () => {
		const r = rig();
		r.set("daemon_status.out", STATUS_JSON);
		r.set("job_list.sleep", "30");
		const out = r.run("label");
		expect(out.stdout).toBe("dg on ?\n");
		expect(out.ms).toBeLessThan(4000);
	});

	test("prints missing with exit 1 when dg is not found", () => {
		const r = rig({ dg: false });
		const out = r.run("label");
		expect(out.stdout).toBe("dg missing\n");
		expect(out.code).toBe(1);
	});

	test("falls back to DG_HOME/bin/dg", () => {
		const r = rig({ dg: false });
		const home = join(r.root, "dghome");
		mkdirSync(join(home, "bin"), { recursive: true });
		writeFileSync(join(home, "bin", "dg"), FAKE_DG);
		chmodSync(join(home, "bin", "dg"), 0o755);
		r.env.DG_HOME = home;
		r.set("daemon_status.out", NO_DAEMON);
		expect(r.run("label").stdout).toBe("dg off\n");
	});

	test("falls back to HOME/.local/bin/dg when DG_HOME is unset", () => {
		const r = rig({ dg: false });
		const local = join(r.env.HOME as string, ".local", "bin");
		mkdirSync(local, { recursive: true });
		writeFileSync(join(local, "dg"), FAKE_DG);
		chmodSync(join(local, "dg"), 0o755);
		r.set("daemon_status.out", NO_DAEMON);
		expect(r.run("label").stdout).toBe("dg off\n");
	});

	test("prints missing when the timeout command is absent", () => {
		const r = rig();
		rmSync(join(r.bin, "timeout"));
		const out = r.run("label");
		expect(out.stdout).toBe("dg missing\n");
		expect(out.code).toBe(1);
		expect(r.calls()).toEqual([]);
	});

	test("never puts job text into the polybar label", () => {
		const r = rig();
		r.set("daemon_status.out", STATUS_JSON);
		r.set("job_list.out", "%{F#ff0000}evil%{F-}  enabled\n");
		const out = r.run("label");
		expect(out.stdout).toBe("dg on 1\n");
		expect(out.stdout).not.toContain("%{");
	});

	test("rejects an unknown word and no word with usage and exit 2", () => {
		const r = rig();
		for (const args of [["nope"], [] as string[]]) {
			const out = r.run(...args);
			expect(out.code).toBe(2);
			expect(out.stderr).toBe("usage: dg-bar.sh label|waybar|menu\n");
			expect(out.stdout).toBe("");
		}
		expect(r.calls()).toEqual([]);
	});
});

type WaybarOut = { text: string; tooltip: string; class: string };

function waybar(r: Rig): { out: Result; json: WaybarOut } {
	const out = r.run("waybar");
	expect(out.stdout.endsWith("\n")).toBe(true);
	expect(out.stdout.trimEnd().includes("\n")).toBe(false);
	return { out, json: JSON.parse(out.stdout) as WaybarOut };
}

posix("dg-bar.sh waybar", () => {
	test("prints text, tooltip and class for a live daemon", () => {
		const r = rig();
		r.set("daemon_status.out", STATUS_JSON);
		r.set("job_list.out", JOB_A + JOB_B);
		const { out, json } = waybar(r);
		expect(out.code).toBe(0);
		expect(json.text).toBe("2");
		expect(json.class).toBe("on");
		expect(json.tooltip).toBe(`dg daemon: running\njobs (2):\n${JOB_A.trim()}\n${JOB_B.trim()}`);
	});

	test("keeps the module visible with one space when a live daemon has no jobs", () => {
		const r = rig();
		r.set("daemon_status.out", STATUS_JSON);
		r.set("job_list.out", "no jobs\n");
		const { json } = waybar(r);
		expect(json.text).toBe(" ");
		expect(json.class).toBe("on");
	});

	test("escapes job text for Pango markup and JSON", () => {
		const r = rig();
		r.set("daemon_status.out", STATUS_JSON);
		r.set("job_list.out", 'a<b>&"q"\\z\t%{F#f00}\x1b[31m  x\n');
		const { json } = waybar(r);
		expect(json.tooltip).toBe('dg daemon: running\njobs (1):\na&lt;b&gt;&amp;"q"\\z\t%{F#f00}[31m  x');
	});

	test("escapes an error line from a failed job list", () => {
		const r = rig();
		r.set("daemon_status.out", STATUS_JSON);
		r.set("job_list.rc", "1");
		r.set("job_list.err", "dg home: default; daemon: x\ndg daemon: <bad> & \"worse\"\n");
		const { json } = waybar(r);
		expect(json.text).toBe("?");
		expect(json.tooltip).toBe('dg daemon: running\ndg daemon: &lt;bad&gt; &amp; "worse"');
	});

	test("reports a stopped daemon", () => {
		const r = rig();
		r.set("daemon_status.out", NO_DAEMON);
		const { out, json } = waybar(r);
		expect(out.code).toBe(0);
		expect(json).toEqual({ text: " ", tooltip: "dg daemon: stopped", class: "off" });
		expect(r.calls()).toEqual(["daemon status"]);
	});

	test("reports a daemon that does not answer with the dg text", () => {
		const r = rig();
		r.set("daemon_status.out", HUNG);
		const { out, json } = waybar(r);
		expect(out.code).toBe(0);
		expect(json.class).toBe("stuck");
		expect(json.text).toBe(" ");
		expect(json.tooltip).toBe(HUNG.trim());
		expect(r.calls()).toEqual(["daemon status"]);
	});

	test("reports a hung call as stuck within the timeout", () => {
		const r = rig();
		r.set("daemon_status.sleep", "30");
		const { out, json } = waybar(r);
		expect(json.class).toBe("stuck");
		expect(json.tooltip).toBe("dg daemon status: no answer in 1 s");
		expect(out.ms).toBeLessThan(4000);
	});

	test("reports a missing dg as valid JSON with exit 0", () => {
		const r = rig({ dg: false });
		const { out, json } = waybar(r);
		expect(out.code).toBe(0);
		expect(json.class).toBe("missing");
		expect(json.text).toBe(" ");
	});
});

posix("dg-bar.sh menu", () => {
	test("lists the state, Stop, and the jobs for a live daemon", () => {
		const r = rig();
		r.set("daemon_status.out", STATUS_JSON);
		r.set("job_list.out", JOB_A + JOB_B);
		const out = r.run("menu");
		expect(out.stdout).toBe("");
		expect(out.code).toBe(0);
		expect(r.menus()[0]).toEqual(["dg daemon: running", "Stop daemon", "Open settings", "--- jobs ---", `  ${JOB_A.trim()}`, `  ${JOB_B.trim()}`]);
	});

	test("lists Start for a stopped daemon and runs it for that pick", () => {
		const r = rig();
		r.set("daemon_status.out", NO_DAEMON);
		r.set("job_list.out", NO_JOBS);
		r.set("pick", "Start daemon\n");
		r.set("daemon_start.out", "dg daemon started on 127.0.0.1:47823 (pid 4242, version 9.20.3)\n");
		r.run("menu");
		expect(r.menus()[0]).toEqual(["dg daemon: stopped", "Start daemon", "--- jobs ---", `  ${NO_JOBS.trim()}`]);
		expect(r.calls().filter((c) => c === "daemon start")).toHaveLength(1);
		expect(r.calls().filter((c) => c.startsWith("daemon stop"))).toHaveLength(0);
		expect(r.menus()[1]).toEqual(["dg daemon started on 127.0.0.1:47823 (pid 4242, version 9.20.3)"]);
	});

	test("runs plain dg daemon stop once for the Stop pick and shows the result", () => {
		const r = rig();
		r.set("daemon_status.out", STATUS_JSON);
		r.set("job_list.out", JOB_A);
		r.set("pick", "Stop daemon\n");
		r.set("daemon_stop.out", "dg daemon stopped (pid 4242)\n");
		r.run("menu");
		expect(r.calls()).toEqual(["daemon status", "job list", "daemon stop"]);
		expect(r.menus()[1]).toEqual(["dg daemon stopped (pid 4242)"]);
	});

	test("shows the last stderr line when stop fails", () => {
		const r = rig();
		r.set("daemon_status.out", STATUS_JSON);
		r.set("job_list.out", JOB_A);
		r.set("pick", "Stop daemon\n");
		r.set("daemon_stop.rc", "1");
		r.set("daemon_stop.err", "first line\ndg daemon: did not stop within 10 s — run dg daemon stop --force\n");
		r.run("menu");
		expect(r.menus()[1]).toEqual(["dg daemon: did not stop within 10 s — run dg daemon stop --force"]);
	});

	test("runs nothing when the menu returns no pick", () => {
		const r = rig();
		r.set("daemon_status.out", STATUS_JSON);
		r.set("job_list.out", JOB_A);
		const out = r.run("menu");
		expect(out.code).toBe(0);
		expect(r.calls()).toEqual(["daemon status", "job list"]);
		expect(r.menus()).toHaveLength(1);
	});

	test("runs nothing when a job source path forges a Stop daemon line", () => {
		const r = rig();
		r.set("daemon_status.out", STATUS_JSON);
		r.set("job_list.out", `${JOB_A.trim()}  /srv/a\nStop daemon\nb\n`);
		r.set("pick", "  Stop daemon\n");
		r.run("menu");
		expect(r.menus()[0]).toEqual([
			"dg daemon: running",
			"Stop daemon",
			"Open settings",
			"--- jobs ---",
			`  ${JOB_A.trim()}  /srv/a`,
			"  Stop daemon",
			"  b",
		]);
		expect(r.calls().filter((c) => c === "daemon stop")).toHaveLength(0);
	});

	test("shows the job list without asking for the JSON list", () => {
		const r = rig();
		r.set("daemon_status.out", STATUS_JSON);
		r.set("job_list.out", JOB_A);
		r.set("job_list_--json.rc", "1");
		r.run("menu");
		expect(r.calls()).toEqual(["daemon status", "job list"]);
		expect(r.menus()[0]).toEqual(["dg daemon: running", "Stop daemon", "Open settings", "--- jobs ---", `  ${JOB_A.trim()}`]);
	});

	test("runs nothing when the pick is a job line", () => {
		const r = rig();
		r.set("daemon_status.out", STATUS_JSON);
		r.set("job_list.out", JOB_A);
		r.set("pick", JOB_A);
		r.run("menu");
		expect(r.calls()).toEqual(["daemon status", "job list"]);
		expect(r.menus()).toHaveLength(1);
	});

	test("offers no Start or Stop for a daemon that does not answer and skips the job list", () => {
		const r = rig();
		r.set("daemon_status.out", HUNG);
		r.set("pick", "Stop daemon\n");
		r.run("menu");
		expect(r.menus()[0]).toEqual([HUNG.trim()]);
		expect(r.calls()).toEqual(["daemon status"]);
	});

	test("ignores a Start pick while the daemon is running", () => {
		const r = rig();
		r.set("daemon_status.out", STATUS_JSON);
		r.set("job_list.out", JOB_A);
		r.set("pick", "Start daemon\n");
		r.run("menu");
		expect(r.calls()).toEqual(["daemon status", "job list"]);
	});

	test("shows the dg error line and not the home line when the job list fails", () => {
		const r = rig();
		r.set("daemon_status.out", STATUS_JSON);
		r.set("job_list.rc", "1");
		r.set("job_list.err", "dg home: default; daemon: x\ndg daemon: boom\n");
		r.run("menu");
		expect(r.menus()[0]).toEqual(["dg daemon: running", "Stop daemon", "Open settings", "--- jobs ---", "  dg daemon: boom"]);
	});

	test("shows the reason when dg is missing", () => {
		const r = rig({ dg: false });
		r.run("menu");
		expect(r.menus()[0]).toEqual(["dg bar: dg not found"]);
	});

	test("opens the settings address once for the Open settings pick", async () => {
		const r = rig();
		r.set("daemon_status.out", STATUS_JSON);
		r.set("job_list.out", JOB_A);
		r.set("pick", "Open settings\n");
		r.set("daemon_settings.out", `${SETTINGS_URL}\n`);
		r.run("menu");
		await waitFor(() => r.opened().length > 0);
		expect(r.calls()).toEqual(["daemon status", "job list", "daemon settings"]);
		expect(r.opened()).toEqual([SETTINGS_URL]);
		expect(r.menus()).toHaveLength(1);
	});

	test("opens the settings address with xdg-open when DG_BAR_OPEN is unset", async () => {
		const r = rig();
		delete r.env.DG_BAR_OPEN;
		symlinkSync(join(r.root, "open"), join(r.bin, "xdg-open"));
		r.set("daemon_status.out", STATUS_JSON);
		r.set("pick", "Open settings\n");
		r.set("daemon_settings.out", `${SETTINGS_URL}\n`);
		r.run("menu");
		await waitFor(() => r.opened().length > 0);
		expect(r.opened()).toEqual([SETTINGS_URL]);
	});

	test("passes the words of DG_BAR_OPEN before the address", async () => {
		const r = rig();
		r.env.DG_BAR_OPEN = `${r.env.DG_BAR_OPEN} --new-window`;
		r.set("daemon_status.out", STATUS_JSON);
		r.set("pick", "Open settings\n");
		r.set("daemon_settings.out", `${SETTINGS_URL}\n`);
		r.run("menu");
		await waitFor(() => r.opened().length > 1);
		expect(r.opened()).toEqual(["--new-window", SETTINGS_URL]);
	});

	test("shows the refusal of the Bun daemon and opens nothing", () => {
		const r = rig();
		r.set("daemon_status.out", STATUS_JSON);
		r.set("pick", "Open settings\n");
		r.set("daemon_settings.rc", "1");
		r.set("daemon_settings.err", "dg daemon: settings need the native daemon.\n");
		r.run("menu");
		expect(r.menus()[1]).toEqual(["dg daemon: settings need the native daemon."]);
		expect(r.opened()).toEqual([]);
	});

	test.each(["", "https://evil.example/settings\n", "http://127.0.0.1:1@evil.example/settings#code=x\n", "http://127.0.0.1:47823/chat\n", "http://127.0.0.1:47823/settings#code=\n", "$(touch pwned)\n"])("opens nothing when dg prints %j in place of a local address", (text) => {
		const r = rig();
		r.set("daemon_status.out", STATUS_JSON);
		r.set("pick", "Open settings\n");
		r.set("daemon_settings.out", text);
		r.run("menu");
		expect(r.menus()[1]).toEqual(["dg daemon settings: no local address"]);
		expect(r.opened()).toEqual([]);
	});

	test("ends and removes its temporary folder while the browser still runs", () => {
		const r = rig();
		r.set("daemon_status.out", STATUS_JSON);
		r.set("pick", "Open settings\n");
		r.set("daemon_settings.out", `${SETTINGS_URL}\n`);
		r.set("open.sleep", "3");
		expect(r.run("menu").ms).toBeLessThan(2500);
		expect(readdirSync(r.root).filter((name) => name.startsWith("dg-bar."))).toEqual([]);
	});

	test("says so when the open command fails", async () => {
		const r = rig();
		r.set("daemon_status.out", STATUS_JSON);
		r.set("pick", "Open settings\n");
		r.set("daemon_settings.out", `${SETTINGS_URL}\n`);
		r.set("open.rc", "3");
		r.run("menu");
		await waitFor(() => (r.menus()[1]?.length ?? 0) > 0);
		expect(r.menus()[1]).toEqual(["dg bar: could not open the settings page"]);
	});

	test.each([
		["off", NO_DAEMON],
		["stuck", HUNG],
	])("shows no Open settings and ignores that pick in state %s", (_state, status) => {
		const r = rig();
		r.set("daemon_status.out", status);
		r.set("job_list.out", NO_JOBS);
		r.set("pick", "Open settings\n");
		r.run("menu");
		expect(r.menus()[0]).not.toContain("Open settings");
		expect(r.calls()).not.toContain("daemon settings");
	});

	test("runs nothing when a job source path forges an Open settings line", () => {
		const r = rig();
		r.set("daemon_status.out", STATUS_JSON);
		r.set("job_list.out", `${JOB_A.trim()}  /srv/a\nOpen settings\n`);
		r.set("pick", "  Open settings\n");
		r.run("menu");
		expect(r.menus()[0]?.at(-1)).toBe("  Open settings");
		expect(r.calls()).not.toContain("daemon settings");
	});

	test("uses dmenu with its default arguments when DG_BAR_MENU is unset", () => {
		const r = rig({ menu: "dmenu" });
		r.set("daemon_status.out", NO_DAEMON);
		r.set("job_list.out", NO_JOBS);
		r.run("menu");
		expect(readFileSync(join(r.dir, "menu.log"), "utf8").split("\n")[0]).toBe("@@ -i -l 20 -p dg");
	});
});

posix("dg-bar.sh source", () => {
	const source = readFileSync(SCRIPT, "utf8");

	test("is POSIX sh with no comment except the shebang", () => {
		expect(source.startsWith("#!/bin/sh\n")).toBe(true);
		expect(source.split("\n").filter((line) => line.trimStart().startsWith("#"))).toEqual(["#!/bin/sh"]);
		expect(Bun.spawnSync(["/bin/sh", "-n", SCRIPT]).exitCode).toBe(0);
	});

	test("does not signal, fetch, read pid files, or force a stop", () => {
		for (const word of ["kill", "curl", "daemon.pid", "--force", "owner.token", "[[ "]) {
			expect(source).not.toContain(word);
		}
	});

	test.skipIf(!existsSync("/usr/bin/dash") && !existsSync("/bin/dash"))("runs under dash", () => {
		const dash = existsSync("/usr/bin/dash") ? "/usr/bin/dash" : "/bin/dash";
		const r = rig();
		r.set("daemon_status.out", NO_DAEMON);
		const out = Bun.spawnSync([dash, SCRIPT, "label"], { env: r.env, stdin: "ignore" });
		expect(out.stdout.toString()).toBe("dg off\n");
	});
});
