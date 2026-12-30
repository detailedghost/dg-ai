import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DgCliError } from "../src/errors";
import { resolveDgPaths } from "../src/node/dg-paths";
import { DG_TOML_DEFAULTS, DG_TOML_SECTIONS, dbMigrateEnabled, mergeDgToml, readDgToml, readPhiSitesFor, setting, writeDgToml, writeDgTomlDoc } from "../src/node/dg-toml";

const FAKE_TOKEN = `ghp_${"Fake0".repeat(7)}x`;

let home: string;
let file: string;
let env: Record<string, string>;

beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "dg-toml-"));
	mkdirSync(join(home, "config"));
	file = join(home, "config", "config.toml");
	env = { DG_HOME: home };
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function caught(fn: () => unknown): DgCliError {
	try {
		fn();
	} catch (error) {
		expect(error).toBeInstanceOf(DgCliError);
		return error as DgCliError;
	}
	throw new Error("expected a DgCliError");
}

describe("readDgToml", () => {
	test("returns defaults for a missing file", () => {
		const doc = readDgToml(env);

		expect(doc.install.cli_only).toBe(false);
		expect(doc.hooks).toEqual({});
		expect(doc.refs.aliases).toEqual({});
		expect(doc.plugins).toEqual({});
	});

	test("reads each section from config.toml", () => {
		writeFileSync(
			file,
			[
				"[hooks.spelling]",
				'locale = "en-GB"',
				"[install]",
				"cli_only = true",
				"[refs]",
				'default_repo = "acme/app"',
				"[refs.aliases]",
				'app = "acme/app"',
				"[plugins.foo]",
				"enabled = false",
				'source = "github:acme/foo"',
				"[plugins.foo.settings]",
				"depth = 3",
				"",
			].join("\n"),
		);

		const doc = readDgToml(env);

		expect(doc.hooks).toEqual({ spelling: { locale: "en-GB" } });
		expect(doc.install.cli_only).toBe(true);
		expect(doc.refs).toEqual({ default_repo: "acme/app", aliases: { app: "acme/app" } });
		expect(doc.plugins.foo).toEqual({ enabled: false, allow_remote: false, fail_closed: false, source: "github:acme/foo", settings: { depth: 3 } });
	});

	test("throws a DgCliError with file, line, key and a next step for a wrong type", () => {
		writeFileSync(file, ["[hooks.spelling]", 'locale = "en-US"', "", "[install]", 'cli_only = "yes"', ""].join("\n"));

		const error = caught(() => readDgToml(env));

		expect(error.message).toBe(
			`dg config: ${file}:5: install.cli_only must be a boolean, got "yes". Next: run dg config edit, or dg config set install.cli_only <value>.`,
		);
	});

	test("throws a DgCliError with the line of a TOML syntax error", () => {
		writeFileSync(file, ["[install]", "cli_only = ", ""].join("\n"));

		const error = caught(() => readDgToml(env));

		expect(error.message).toStartWith(`dg config: ${file}:2: `);
		expect(error.message).toContain("Next: run dg config edit");
	});

	test("refuses an unknown section", () => {
		writeFileSync(file, ["[nope]", "x = 1", ""].join("\n"));

		expect(caught(() => readDgToml(env)).message).toContain(`${file}:1: nope is not a dg config section`);
	});

	test("refuses a plain token in plugin settings without printing it", () => {
		writeFileSync(file, ["[plugins.foo.settings]", `token = "${FAKE_TOKEN}"`, ""].join("\n"));

		const error = caught(() => readDgToml(env));

		expect(error.message).toContain(`${file}:2: plugins.foo.settings.token must be a credential reference`);
		expect(error.message).toContain("dg credentials set");
		expect(error.message).not.toContain(FAKE_TOKEN);
	});

	test("refuses a token-like value under a plain plugin key without printing it", () => {
		writeFileSync(file, ["[plugins.foo.settings]", `endpoint = "${FAKE_TOKEN}"`, ""].join("\n"));

		const error = caught(() => readDgToml(env));

		expect(error.message).toContain("plugins.foo.settings.endpoint must be a credential reference");
		expect(error.message).not.toContain(FAKE_TOKEN);
	});

	test("accepts a credential reference in plugin settings", () => {
		writeFileSync(file, ["[plugins.foo.settings]", 'token = { credential = "foo-token" }', ""].join("\n"));

		expect(readDgToml(env).plugins.foo?.settings).toEqual({ token: { credential: "foo-token" } });
	});

	test("refuses a plain inbox client secret without printing it", () => {
		writeFileSync(file, ["[inbox.gmail]", 'clientSecret = "fake-client-secret-value"', ""].join("\n"));

		const error = caught(() => readDgToml(env));

		expect(error.message).toContain("inbox.gmail.clientSecret must be a credential reference");
		expect(error.message).not.toContain("fake-client-secret-value");
	});

	test("refuses a resolve placeholder anywhere", () => {
		writeFileSync(file, ["[refs.aliases]", 'app = "{{resolve:secretsmanager:x}}"', ""].join("\n"));

		expect(caught(() => readDgToml(env)).message).toContain("refs.aliases.app must not hold a {{resolve:...}} placeholder");
	});

	test("refuses a credential reference with a bad name", () => {
		writeFileSync(file, ["[plugins.foo.settings]", 'token = { credential = "Bad Name" }', ""].join("\n"));

		expect(caught(() => readDgToml(env)).message).toContain("plugins.foo.settings.token must be a credential reference");
	});

	test("allows a number under a secret-named plugin key and a plain path", () => {
		writeFileSync(
			file,
			["[plugins.foo.settings]", "max_tokens = 1000", "token_count = 4", 'data = "/srv/data/some-long-directory-name-2"', ""].join("\n"),
		);

		expect(readDgToml(env).plugins.foo?.settings).toEqual({ max_tokens: 1000, token_count: 4, data: "/srv/data/some-long-directory-name-2" });
	});

	test("checks a token inside an array of plugin settings", () => {
		writeFileSync(file, ["[plugins.foo.settings]", `accounts = [{ token = "${FAKE_TOKEN}" }]`, ""].join("\n"));

		const error = caught(() => readDgToml(env));

		expect(error.message).toContain("plugins.foo.settings.accounts.0.token must be a credential reference");
		expect(error.message).not.toContain(FAKE_TOKEN);
	});

	test("refuses an array of plain values under a secret-named key", () => {
		writeFileSync(file, ["[plugins.foo.settings]", 'token = ["plain-value"]', ""].join("\n"));

		expect(caught(() => readDgToml(env)).message).toContain("plugins.foo.settings.token must be a credential reference");
	});

	test("refuses a plugin name with a dot", () => {
		writeFileSync(file, ['[plugins."a.b".settings]', 'token = "x"', ""].join("\n"));

		expect(() => readDgToml(env)).toThrow(DgCliError);
	});

	test("reads only the DG_HOME file, never the XDG one", () => {
		const xdg = mkdtempSync(join(tmpdir(), "dg-toml-xdg-"));
		try {
			mkdirSync(join(xdg, "dg"));
			writeFileSync(join(xdg, "dg", "config.toml"), "[install]\ncli_only = true\n");

			expect(readDgToml({ ...env, XDG_CONFIG_HOME: xdg }).install.cli_only).toBe(false);
		} finally {
			rmSync(xdg, { recursive: true, force: true });
		}
	});
});

describe("setting", () => {
	test("returns the default when nothing sets the key", () => {
		expect(setting<boolean>("install.cli_only", { env })).toBe(false);
	});

	test("prefers TOML over the default", () => {
		writeFileSync(file, "[install]\ncli_only = true\n");

		expect(setting<boolean>("install.cli_only", { env })).toBe(true);
	});

	test("prefers env over TOML", () => {
		writeFileSync(file, "[install]\ncli_only = true\n");

		expect(setting<boolean>("install.cli_only", { envVar: "DG_CLI_ONLY", env: { ...env, DG_CLI_ONLY: "false" } })).toBe(false);
	});

	test("prefers the flag over env", () => {
		expect(
			setting<boolean>("install.cli_only", { flag: true, envVar: "DG_CLI_ONLY", env: { ...env, DG_CLI_ONLY: "0" } }),
		).toBe(true);
	});

	test("reads a nested TOML value", () => {
		writeFileSync(file, '[refs.aliases]\napp = "acme/app"\n');

		expect(setting<string>("refs.aliases.app", { env })).toBe("acme/app");
	});
});

describe("setting env values", () => {
	test("refuses a number env var that does not parse, and an empty one", () => {
		writeFileSync(file, "[plugins.foo.settings]\ndepth = 3\n");

		for (const raw of ["abc", ""])
			expect(() => setting<number>("plugins.foo.settings.depth", { envVar: "DG_DEPTH", env: { ...env, DG_DEPTH: raw } })).toThrow(
				"DG_DEPTH must be a number",
			);
	});

	test("refuses a boolean env var that does not parse", () => {
		expect(() => setting<boolean>("install.cli_only", { envVar: "DG_CLI_ONLY", env: { ...env, DG_CLI_ONLY: "flase" } })).toThrow(
			"DG_CLI_ONLY must be true or false",
		);
	});
});

describe("writeDgToml", () => {
	test("writes a value with mode 0600 and reads it back", () => {
		writeDgToml("refs.aliases.app", "acme/app", env);

		expect(readDgToml(env).refs.aliases).toEqual({ app: "acme/app" });
		expect(statSync(file).mode & 0o777).toBe(0o600);
	});

	test("keeps the other values in the file", () => {
		writeDgToml("install.cli_only", true, env);
		writeDgToml("hooks.spelling.locale", "en-GB", env);

		const doc = readDgToml(env);
		expect(doc.install.cli_only).toBe(true);
		expect(doc.hooks.spelling).toEqual({ locale: "en-GB" });
	});

	test("validates before it writes and leaves the file unchanged on failure", () => {
		writeDgToml("install.cli_only", true, env);
		const before = readFileSync(file, "utf8");

		expect(() => writeDgToml("install.cli_only", "yes", env)).toThrow(DgCliError);
		expect(readFileSync(file, "utf8")).toBe(before);
	});

	describe("PHI site list", () => {
		beforeEach(() => writeFileSync(file, '[pw]\nphi_sites = [ "https://a.test", "https://b.test" ]\n'));

		test("writeDgToml refuses a list that drops a site", () => {
			const error = caught(() => writeDgToml("pw.phi_sites", ["https://a.test"], env));

			expect(error.message).toContain("the person edits config.toml");
			expect(readDgToml(env).pw.phi_sites).toEqual(["https://a.test", "https://b.test"]);
		});

		test("writeDgToml refuses a site that moves to a narrower host", () => {
			caught(() => writeDgToml("pw.phi_sites", ["https://a.test", "https://x.b.test"], env));
		});

		test("mergeDgToml refuses an empty list", () => {
			caught(() => mergeDgToml({ pw: { phi_sites: [] } }, env));
		});

		test("writeDgTomlDoc refuses a document with no list", () => {
			caught(() => writeDgTomlDoc({ install: { cli_only: true } }, file));
			expect(readDgToml(env).pw.phi_sites).toHaveLength(2);
		});

		test("writeDgToml adds a site and widens one", () => {
			writeDgToml("pw.phi_sites", ["https://a.test", "https://b.test", "https://c.test"], env);
			writeDgToml("pw.phi_sites", ["https://test.a.test", "https://b.test", "https://a.test", "https://c.test"], env);

			expect(readDgToml(env).pw.phi_sites).toHaveLength(4);
		});

		test.each([
			["is not TOML", '[pw\nphi_sites = [ "https://a.test" ]\n'],
			["holds a list of another type", '[pw]\nphi_sites = "https://a.test"\n'],
			["holds an entry that is no site", '[pw]\nphi_sites = [ "https://a.test/chart" ]\n'],
		])("writeDgTomlDoc refuses to replace a file that %s", (_name, text) => {
			writeFileSync(file, text);

			caught(() => writeDgTomlDoc({ install: { cli_only: true } }, file));
			expect(readFileSync(file, "utf8")).toBe(text);
		});

		test.skipIf(process.getuid?.() === 0)("writeDgTomlDoc refuses to replace a file that it cannot read", () => {
			chmodSync(file, 0o000);

			caught(() => writeDgTomlDoc({ install: { cli_only: true } }, file));
			chmodSync(file, 0o600);
			expect(readDgToml(env).pw.phi_sites).toHaveLength(2);
		});

		test.skipIf(process.platform === "win32" || process.getuid?.() === 0)("writeDgTomlDoc refuses to replace a link into a folder that it cannot open", () => {
			const closed = join(home, "closed");
			mkdirSync(closed);
			renameSync(file, join(closed, "config.toml"));
			symlinkSync(join(closed, "config.toml"), file);
			chmodSync(closed, 0o000);

			expect(() => writeDgTomlDoc({ install: { cli_only: true } }, file)).toThrow();
			chmodSync(closed, 0o700);
			expect(readDgToml(env).pw.phi_sites).toHaveLength(2);
		});

		test("writeDgTomlDoc repairs another section and keeps the list", () => {
			writeFileSync(file, '[pw]\nphi_sites = [ "https://a.test" ]\n[install]\ncli_only = "yes"\n');

			writeDgTomlDoc({ pw: { phi_sites: ["https://a.test"] } }, file);
			expect(readDgToml(env).pw.phi_sites).toEqual(["https://a.test"]);
		});

		test("a write through a link waits for the lock beside the real file", () => {
			const linked = join(home, "linked");
			mkdirSync(linked);
			symlinkSync(file, join(linked, "config.toml"));
			const lock = join(home, "config", ".config.lock");
			writeFileSync(lock, `${process.pid}:`);

			const error = caught(() => writeDgTomlDoc({ pw: { phi_sites: ["https://a.test", "https://b.test"] }, install: { cli_only: true } }, join(linked, "config.toml")));

			expect(error.message).toContain(`${lock} is held`);
			expect(readDgToml(env).install.cli_only).toBe(false);
			expect(readdirSync(linked)).toEqual(["config.toml"]);
		}, 15_000);

		describe("a site that another dg process adds while the write waits for it", () => {
			const addsWhileHeld = async () => {
				const script = join(home, "hold.ts");
				writeFileSync(
					script,
					`import { writeFileSync } from "node:fs";
import { withInstallLockSync } from ${JSON.stringify(join(import.meta.dir, "..", "src", "node", "install-lock.ts"))};
withInstallLockSync(${JSON.stringify(join(home, "config"))}, () => {
	process.stdout.write("held");
	Bun.sleepSync(300);
	writeFileSync(${JSON.stringify(file)}, '[pw]\\nphi_sites = [ "https://a.test", "https://b.test", "https://new.test" ]\\n');
}, { fileName: ".config.lock" });`,
				);
				const child = Bun.spawn([process.execPath, script], { stdout: "pipe", stderr: "inherit" });
				await child.stdout.getReader().read();
				return child;
			};

			test("is not dropped by a write of a whole document", async () => {
				const child = await addsWhileHeld();

				const error = caught(() => writeDgTomlDoc({ pw: { phi_sites: ["https://a.test", "https://b.test"] } }, file));
				await child.exited;

				expect(error.message).toContain("https://new.test");
				expect(readDgToml(env).pw.phi_sites).toHaveLength(3);
			});

			test("is kept by a write of another key", async () => {
				const child = await addsWhileHeld();

				writeDgToml("install.cli_only", true, env);
				await child.exited;

				expect(readDgToml(env).pw.phi_sites).toHaveLength(3);
				expect(readDgToml(env).install.cli_only).toBe(true);
				expect(readdirSync(join(home, "config"))).toEqual(["config.toml"]);
			});
		});

		test("an unrelated write keeps the list", () => {
			writeDgToml("install.cli_only", true, env);

			expect(readDgToml(env).pw.phi_sites).toEqual(["https://a.test", "https://b.test"]);
		});
	});

	test("never writes a secret value", () => {
		const error = caught(() => writeDgToml("plugins.foo.settings.token", FAKE_TOKEN, env));

		expect(error.message).not.toContain(FAKE_TOKEN);
		expect(() => statSync(file)).toThrow();
	});

	test("writes a credential reference to a secret field", () => {
		writeDgToml("plugins.foo.settings.token", { credential: "foo-token" }, env);

		expect(readFileSync(file, "utf8")).toContain('credential = "foo-token"');
		expect(readDgToml(env).plugins.foo?.settings.token).toEqual({ credential: "foo-token" });
	});

	test("refuses an unknown section", () => {
		expect(() => writeDgToml("nope.x", 1, env)).toThrow(DgCliError);
	});
});

describe("tray keys", () => {
	const message = (lines: string[]) => {
		writeFileSync(file, lines.join("\n"));
		return caught(() => readDgToml(env)).message;
	};

	test("defaults tray.style to dg and tray.motion to full for no file, an empty file and a bare section", () => {
		expect(readDgToml(env).tray).toEqual({ style: "dg", motion: "full" });
		writeFileSync(file, "");
		expect(readDgToml(env).tray).toEqual({ style: "dg", motion: "full" });
		writeFileSync(file, "[tray]\n");
		expect(readDgToml(env).tray).toEqual({ style: "dg", motion: "full" });
		expect(DG_TOML_DEFAULTS["tray.style"]).toBe("dg");
		expect(DG_TOML_DEFAULTS["tray.motion"]).toBe("full");
	});

	test("names tray right after pw in the sections", () => {
		expect(DG_TOML_SECTIONS[DG_TOML_SECTIONS.indexOf("pw") + 1]).toBe("tray");
	});

	test("reads system and still", () => {
		writeFileSync(file, ['[tray]', 'style = "system"', 'motion = "still"', ""].join("\n"));

		expect(readDgToml(env).tray).toEqual({ style: "system", motion: "still" });
		expect(setting<string>("tray.style", { env })).toBe("system");
		expect(setting<string>("tray.motion", { env })).toBe("still");
	});

	test("rejects a tray.style outside dg and system and names line 2", () => {
		expect(message(["[tray]", 'style = "native"', ""])).toBe(
			`dg config: ${file}:2: tray.style must be dg or system, got "native". Next: run dg config edit.`,
		);
	});

	test("checks tray.style with case", () => {
		expect(message(["[tray]", 'style = "DG"', ""])).toContain('tray.style must be dg or system, got "DG"');
	});

	test("rejects a tray.style that is not a string", () => {
		expect(message(["[tray]", "style = 1", ""])).toContain("tray.style must be dg or system, got 1");
	});

	test("rejects a tray.motion outside full and still", () => {
		expect(message(["[tray]", 'motion = "slow"', ""])).toBe(
			`dg config: ${file}:2: tray.motion must be full or still, got "slow". Next: run dg config edit.`,
		);
	});

	test("rejects a third tray key", () => {
		expect(message(["[tray]", 'color = "red"', ""])).toBe(
			`dg config: ${file}:2: tray.color is not a dg config key. Next: run dg config edit.`,
		);
	});

	test("points a tray value that is not a table to the editor", () => {
		expect(message(['tray = "x"', ""])).toBe(`dg config: ${file}:1: tray must be a table, got "x". Next: run dg config edit.`);
	});

	test("points a tray placeholder to the editor", () => {
		expect(message(["[tray]", 'style = "{{resolve:secretsmanager:x}}"', ""])).toBe(
			`dg config: ${file}:2: tray.style must not hold a {{resolve:...}} placeholder. Next: run dg config edit.`,
		);
	});

	test("rejects a tray value that is not a table", () => {
		expect(message(['tray = "x"', ""])).toContain("tray must be a table");
	});
});

describe("pw and front keys", () => {
	test("hands out a frozen default for pw.phi_sites", () => {
		expect(Object.isFrozen(DG_TOML_DEFAULTS["pw.phi_sites"])).toBe(true);
	});

	test("default pw.mode to auto, pw.phi_sites to empty and front.enabled to true", () => {
		expect(setting<string>("pw.mode", { env })).toBe("auto");
		expect(setting<string[]>("pw.phi_sites", { env })).toEqual([]);
		expect(setting<boolean>("front.enabled", { env })).toBe(true);
		expect(readDgToml(env).pw).toEqual({ mode: "auto", phi_sites: [], blood: true });
		expect(readDgToml(env).front.enabled).toBe(true);
	});

	test("reads the pw and front keys from config.toml", () => {
		writeFileSync(
			file,
			["[pw]", 'mode = "local"', 'phi_sites = ["https://ehr.example.org", "http://localhost:8080"]', "[front]", "enabled = false", ""].join("\n"),
		);

		expect(readDgToml(env).pw).toEqual({ mode: "local", phi_sites: ["https://ehr.example.org", "http://localhost:8080"], blood: true });
		expect(readDgToml(env).front.enabled).toBe(false);
	});

	test("rejects a pw.mode outside ext, local and auto", () => {
		writeFileSync(file, ["[pw]", 'mode = "both"', ""].join("\n"));

		expect(caught(() => readDgToml(env)).message).toBe(
			`dg config: ${file}:2: pw.mode must be ext, local or auto, got "both". Next: run dg config edit, or dg config set pw.mode <value>.`,
		);
	});

	test("rejects a config that still sets browser.mode and names pw.mode", () => {
		writeFileSync(file, ["[browser]", 'mode = "ext"', ""].join("\n"));

		expect(caught(() => readDgToml(env)).message).toBe(
			`dg config: ${file}:2: browser.mode moved to pw.mode. Next: run dg config edit, or dg config set pw.mode <value>.`,
		);
	});

	test("rejects pw.phi_sites that is not a list of site keys", () => {
		writeFileSync(file, ["[pw]", 'phi_sites = "https://a.org"', ""].join("\n"));
		expect(caught(() => readDgToml(env)).message).toBe(
			`dg config: ${file}:2: pw.phi_sites must be a list of site keys such as "https://example.org", got "https://a.org". Next: run dg config edit, or dg config set pw.phi_sites <value>.`,
		);
		writeFileSync(file, ["[pw]", 'phi_sites = ["example.org"]', ""].join("\n"));
		expect(caught(() => readDgToml(env)).message).toBe(
			`dg config: ${file}:2: pw.phi_sites.0 must be a site key such as "https://example.org", got "example.org". Next: run dg config edit, or dg config set pw.phi_sites.0 <value>.`,
		);
	});

	test("rejects more than 256 pw.phi_sites entries and accepts exactly 256", () => {
		const list = (count: number) => `phi_sites = [${Array.from({ length: count }, (_, i) => `"https://h${i}.example.org"`).join(", ")}]`;
		writeFileSync(file, ["[pw]", list(256), ""].join("\n"));
		expect(readDgToml(env).pw.phi_sites).toHaveLength(256);
		writeFileSync(file, ["[pw]", list(257), ""].join("\n"));
		expect(caught(() => readDgToml(env)).message).toBe(
			`dg config: ${file}:2: pw.phi_sites holds more than 256 site keys. Next: run dg config edit, or dg config set pw.phi_sites <value>.`,
		);
	});

	describe("the size of the block that pw.phi_sites needs", () => {
		const host = (number: number, length: number) =>
			[...`h${number}`.padEnd(length, "a")].map((letter, at) => (at % 64 === 63 ? "." : letter)).join("");
		const long = Array.from({ length: 120 }, (_, n) => `https://${host(n, 253)}`);
		const full = (last: string) => [...long, `https://${host(120, 177)}`, `https://${host(121, 177)}`, "http://[::1]", last];
		const ipv4 = (count: number) => Array.from({ length: count }, (_, n) => `http://10.0.0.${n + 1}`);
		const save = (sites: string[]) => writeFileSync(file, `[pw]\nphi_sites = ${JSON.stringify(sites)}\n`);

		test("accepts a list that needs exactly the most bytes", () => {
			save(full("http://[::12]"));
			expect(readDgToml(env).pw.phi_sites).toHaveLength(124);
		});

		test("rejects a list that needs one byte more", () => {
			save(full("http://[::123]"));
			expect(caught(() => readPhiSitesFor(resolveDgPaths({ env }), { env })).message).toBe(
				`dg config: ${file}:2: pw.phi_sites needs 130945 bytes of browser rules; the limit is 130944. Next: run dg config edit, or dg config set pw.phi_sites <value>.`,
			);
		});

		test("counts the rules of a host once when it is listed again with another scheme or port", () => {
			save([...full("http://[::12]"), `http://${host(0, 253)}:8080`, "https://[::1]:3000"]);
			expect(readDgToml(env).pw.phi_sites).toHaveLength(126);
		});

		test("counts the three rules of an IPv4 host", () => {
			const names = [...long, `https://${host(120, 253)}`];
			save([...names, ...ipv4(6)]);
			expect(readDgToml(env).pw.phi_sites).toHaveLength(127);
			save([...names, ...ipv4(7)]);
			expect(caught(() => readDgToml(env)).message).toContain("needs 130955 bytes");
		});
	});

	test("rejects a pw.phi_sites key whose host ends with a dot", () => {
		writeFileSync(file, ["[pw]", 'phi_sites = ["https://ehr.example.org."]', ""].join("\n"));
		expect(caught(() => readDgToml(env)).message).toContain("pw.phi_sites.0 must be a site key");
	});

	test("rejects an unknown pw key", () => {
		writeFileSync(file, ["[pw]", "speed = 1", ""].join("\n"));

		expect(caught(() => readDgToml(env)).message).toContain("pw.speed is not a dg config key");
	});

	test("rejects a front.enabled that is not a boolean", () => {
		writeFileSync(file, ["[front]", 'enabled = "no"', ""].join("\n"));

		expect(caught(() => readDgToml(env)).message).toBe(
			`dg config: ${file}:2: front.enabled must be a boolean, got "no". Next: run dg config edit, or dg config set front.enabled <value>.`,
		);
	});

	test("rejects an unknown key in either section", () => {
		writeFileSync(file, ["[front]", "speed = 1", ""].join("\n"));

		expect(caught(() => readDgToml(env)).message).toContain("front.speed is not a dg config key");
	});
});

describe("phone.native key", () => {
	test("defaults to true and reads false from config.toml", () => {
		expect(setting<boolean>("phone.native", { env })).toBe(true);
		expect(readDgToml(env).phone.native).toBe(true);

		writeFileSync(file, ["[phone]", "native = false", ""].join("\n"));

		expect(readDgToml(env).phone.native).toBe(false);
		expect(setting<boolean>("phone.native", { env })).toBe(false);
	});

	test("lets DG_PHONE_NATIVE beat config.toml", () => {
		writeFileSync(file, ["[phone]", "native = true", ""].join("\n"));

		expect(setting<boolean>("phone.native", { envVar: "DG_PHONE_NATIVE", env: { ...env, DG_PHONE_NATIVE: "0" } })).toBe(false);
	});

	test("rejects a phone.native that is not a boolean", () => {
		writeFileSync(file, ["[phone]", 'native = "no"', ""].join("\n"));

		expect(caught(() => readDgToml(env)).message).toBe(
			`dg config: ${file}:2: phone.native must be a boolean, got "no". Next: run dg config edit, or dg config set phone.native <value>.`,
		);
	});

	test("rejects an unknown key in the phone section", () => {
		writeFileSync(file, ["[phone]", "speed = 1", ""].join("\n"));

		expect(caught(() => readDgToml(env)).message).toContain("phone.speed is not a dg config key");
	});
});

describe("daemon.native key", () => {
	test("defaults to true and reads false from config.toml", () => {
		expect(setting<boolean>("daemon.native", { env })).toBe(true);
		expect(readDgToml(env).daemon.native).toBe(true);

		writeFileSync(file, ["[daemon]", "native = false", ""].join("\n"));

		expect(readDgToml(env).daemon.native).toBe(false);
		expect(setting<boolean>("daemon.native", { env })).toBe(false);
	});

	test("lists daemon among the sections and daemon.native among the defaults", () => {
		expect(DG_TOML_SECTIONS).toContain("daemon");
		expect(DG_TOML_DEFAULTS["daemon.native"]).toBe(true);
	});

	test("lets DG_DAEMON_NATIVE beat config.toml", () => {
		writeFileSync(file, ["[daemon]", "native = true", ""].join("\n"));

		expect(setting<boolean>("daemon.native", { envVar: "DG_DAEMON_NATIVE", env: { ...env, DG_DAEMON_NATIVE: "0" } })).toBe(false);
	});

	test("rejects a daemon.native that is not a boolean with the text the C# parser also prints", () => {
		writeFileSync(file, ["[daemon]", 'native = "yes"', ""].join("\n"));

		expect(caught(() => readDgToml(env)).message).toBe(
			`dg config: ${file}:2: daemon.native must be a boolean, got "yes". Next: run dg config edit, or dg config set daemon.native <value>.`,
		);
	});

	test("rejects an unknown key in the daemon section", () => {
		writeFileSync(file, ["[daemon]", "speed = 1", ""].join("\n"));

		expect(caught(() => readDgToml(env)).message).toContain("daemon.speed is not a dg config key");
	});
});

describe("pw.blood key", () => {
	test("is true for no file, an empty file and [pw] alone, and false when the file says false", () => {
		expect(readDgToml(env).pw.blood).toBe(true);
		writeFileSync(file, "");
		expect(readDgToml(env).pw.blood).toBe(true);
		writeFileSync(file, "[pw]\n");
		expect(readDgToml(env).pw.blood).toBe(true);
		writeFileSync(file, ["[pw]", "blood = false", ""].join("\n"));
		expect(readDgToml(env).pw.blood).toBe(false);
		expect(setting<boolean>("pw.blood", { env })).toBe(false);
	});

	test("is a default key that follows pw.phi_sites", () => {
		expect(DG_TOML_DEFAULTS["pw.blood"]).toBe(true);
		const keys = Object.keys(DG_TOML_DEFAULTS);
		expect(keys.indexOf("pw.blood")).toBe(keys.indexOf("pw.phi_sites") + 1);
	});

	test("refuses a value that is not a boolean", () => {
		writeFileSync(file, ["[pw]", 'blood = "yes"', ""].join("\n"));
		expect(caught(() => readDgToml(env)).message).toBe(
			`dg config: ${file}:2: pw.blood must be a boolean, got "yes". Next: run dg config edit, or dg config set pw.blood <value>.`,
		);
	});
});

describe("db.migrate key", () => {
	test("defaults to true and reads false from config.toml", () => {
		expect(setting<boolean>("db.migrate", { env })).toBe(true);
		expect(readDgToml(env).db.migrate).toBe(true);

		writeFileSync(file, ["[db]", "migrate = false", ""].join("\n"));

		expect(readDgToml(env).db.migrate).toBe(false);
		expect(setting<boolean>("db.migrate", { env })).toBe(false);
	});

	test("lists db among the sections and db.migrate among the defaults", () => {
		expect(DG_TOML_SECTIONS).toContain("db");
		expect(DG_TOML_DEFAULTS["db.migrate"]).toBe(true);
	});

	test("lets DG_DB_MIGRATE beat config.toml in both directions", () => {
		writeFileSync(file, ["[db]", "migrate = false", ""].join("\n"));
		expect(setting<boolean>("db.migrate", { envVar: "DG_DB_MIGRATE", env: { ...env, DG_DB_MIGRATE: "1" } })).toBe(true);

		writeFileSync(file, ["[db]", "migrate = true", ""].join("\n"));
		expect(setting<boolean>("db.migrate", { envVar: "DG_DB_MIGRATE", env: { ...env, DG_DB_MIGRATE: "off" } })).toBe(false);
	});

	test("refuses a DG_DB_MIGRATE that is not a boolean word", () => {
		expect(caught(() => setting<boolean>("db.migrate", { envVar: "DG_DB_MIGRATE", env: { ...env, DG_DB_MIGRATE: "maybe" } })).message).toBe(
			"dg config: DG_DB_MIGRATE must be true or false (or 1, 0, yes, no, on, off). Next: fix or unset DG_DB_MIGRATE.",
		);
	});

	test("dbMigrateEnabled reads the config.toml of the given paths, with DG_DB_MIGRATE first", () => {
		const paths = resolveDgPaths({ env });
		expect(dbMigrateEnabled(paths, env)).toBe(true);
		expect(dbMigrateEnabled(paths, { ...env, DG_DB_MIGRATE: "0" })).toBe(false);

		writeFileSync(file, ["[db]", "migrate = false", ""].join("\n"));
		expect(dbMigrateEnabled(paths, env)).toBe(false);
		expect(dbMigrateEnabled(paths, { ...env, DG_DB_MIGRATE: "1" })).toBe(true);
		expect(caught(() => dbMigrateEnabled(paths, { ...env, DG_DB_MIGRATE: "" })).message).toContain("DG_DB_MIGRATE must be true or false");
	});

	test.skipIf(process.platform === "win32")("dbMigrateEnabled refuses a config.toml that cannot be looked up, as the C# gate turns the move off", () => {
		const paths = resolveDgPaths({ env });
		symlinkSync(file, file);

		expect(caught(() => dbMigrateEnabled(paths, env)).message).toBe(
			`dg config: ${file} cannot be read (ELOOP). Next: fix the link or the folder permissions, or set DG_DB_MIGRATE.`,
		);
		expect(dbMigrateEnabled(paths, { ...env, DG_DB_MIGRATE: "1" })).toBe(true);
	});

	test.skipIf(process.platform === "win32")("dbMigrateEnabled refuses a config.toml link that points to nothing, and a linked config folder that points to nothing", () => {
		const paths = resolveDgPaths({ env });
		const refusal = `dg config: ${file} cannot be read (ENOENT). Next: fix the link or the folder permissions, or set DG_DB_MIGRATE.`;
		symlinkSync(join(home, "missing.toml"), file);

		expect(caught(() => dbMigrateEnabled(paths, env)).message).toBe(refusal);
		expect(dbMigrateEnabled(paths, { ...env, DG_DB_MIGRATE: "1" })).toBe(true);

		rmSync(join(home, "config"), { recursive: true });
		symlinkSync(join(home, "missing-config"), join(home, "config"));

		expect(caught(() => dbMigrateEnabled(paths, env)).message).toBe(refusal);
	});

	test.skipIf(process.platform === "win32")("dbMigrateEnabled refuses a link that runs through a file, as the C# gate does", () => {
		const paths = resolveDgPaths({ env });
		const refusal = `dg config: ${file} cannot be read (ENOTDIR). Next: fix the link or the folder permissions, or set DG_DB_MIGRATE.`;
		writeFileSync(join(home, "plain"), "");
		symlinkSync(join(home, "plain", "missing.toml"), file);

		expect(caught(() => dbMigrateEnabled(paths, env)).message).toBe(refusal);

		rmSync(join(home, "config"), { recursive: true });
		symlinkSync(join(home, "plain", "missing-config"), join(home, "config"));

		expect(caught(() => dbMigrateEnabled(paths, env)).message).toBe(refusal);
	});

	test("dbMigrateEnabled keeps the move on when nothing links to the config.toml, and for a config folder that is a file", () => {
		const paths = resolveDgPaths({ env });
		expect(dbMigrateEnabled(paths, env)).toBe(true);

		rmSync(join(home, "config"), { recursive: true });
		expect(dbMigrateEnabled(paths, env)).toBe(true);

		writeFileSync(join(home, "config"), "");
		expect(dbMigrateEnabled(paths, env)).toBe(true);
	});

	test.each(["config", join("config", "deeper")])("readPhiSites refuses a config folder that is a file or lies below one: %s", (folder) => {
		rmSync(join(home, "config"), { recursive: true });
		writeFileSync(join(home, "config"), "");
		const paths = { ...resolveDgPaths({ env }), configTomlPath: join(home, folder, "config.toml") };

		expect(caught(() => readPhiSitesFor(paths, { env })).message).toBe(
			`dg config: ${paths.configTomlPath} cannot be read (ENOTDIR). Next: fix the link or the folder permissions.`,
		);
	});

	test("readPhiSites gives no sites when the config folder does not exist", () => {
		rmSync(join(home, "config"), { recursive: true });

		expect(readPhiSitesFor(resolveDgPaths({ env }), { env })).toEqual([]);
	});

	test("rejects a db.migrate that is not a boolean with the text the C# parser also prints", () => {
		writeFileSync(file, ["[db]", 'migrate = "yes"', ""].join("\n"));

		expect(caught(() => readDgToml(env)).message).toBe(
			`dg config: ${file}:2: db.migrate must be a boolean, got "yes". Next: run dg config edit, or dg config set db.migrate <value>.`,
		);
	});

	test("rejects an unknown key in the db section", () => {
		writeFileSync(file, ["[db]", "speed = 1", ""].join("\n"));

		expect(caught(() => readDgToml(env)).message).toContain("db.speed is not a dg config key");
	});
});

describe("plugins fail_closed", () => {
	test("defaults to false and reads true from config.toml", () => {
		writeFileSync(file, ["[plugins.foo]", "enabled = true", "[plugins.bar]", "fail_closed = true", ""].join("\n"));

		const { plugins } = readDgToml(env);

		expect(plugins.foo?.fail_closed).toBe(false);
		expect(plugins.bar?.fail_closed).toBe(true);
	});

	test("rejects a value that is not a boolean", () => {
		writeFileSync(file, ["[plugins.foo]", 'fail_closed = "yes"', ""].join("\n"));

		expect(caught(() => readDgToml(env)).message).toBe(
			`dg config: ${file}:2: plugins.foo.fail_closed must be a boolean, got "yes". Next: run dg config edit, or dg config set plugins.foo.fail_closed <value>.`,
		);
	});
});

describe("plugins allow_remote", () => {
	test("defaults to false and reads true from config.toml", () => {
		writeFileSync(file, ["[plugins.foo]", "enabled = true", "[plugins.bar]", "allow_remote = true", ""].join("\n"));

		const { plugins } = readDgToml(env);

		expect(plugins.foo?.allow_remote).toBe(false);
		expect(plugins.bar?.allow_remote).toBe(true);
	});

	test("rejects a value that is not a boolean", () => {
		writeFileSync(file, ["[plugins.foo]", 'allow_remote = "yes"', ""].join("\n"));

		expect(caught(() => readDgToml(env)).message).toBe(
			`dg config: ${file}:2: plugins.foo.allow_remote must be a boolean, got "yes". Next: run dg config edit, or dg config set plugins.foo.allow_remote <value>.`,
		);
	});
});

describe("plugins.notify.settings.enabled", () => {
	const key = "plugins.notify.settings.enabled";
	let home: string;
	let env: Record<string, string>;
	beforeEach(() => {
		home = mkdtempSync(join(tmpdir(), "dg-toml-notify-"));
		env = { HOME: home, DG_HOME: home };
	});
	afterEach(() => rmSync(home, { recursive: true, force: true }));

	test("defaults to true", () => {
		expect(DG_TOML_DEFAULTS[key]).toBe(true);
		expect(setting<boolean>(key, { env })).toBe(true);
	});

	test("refuses a value that is not a boolean before it saves it", () => {
		expect(() => writeDgToml(key, "flase", env)).toThrow(`${key} must be a boolean, got "flase"`);
		expect(setting<boolean>(key, { env })).toBe(true);
	});

	test("saves false", () => {
		writeDgToml(key, false, env);
		expect(setting<boolean>(key, { env })).toBe(false);
	});
});
