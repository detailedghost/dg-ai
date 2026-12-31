import { describe, expect, spyOn, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { isWSL } from "@dg/common/node";
import {
	acquireProtonLock,
	assertProtonSignedIn,
	isProtonSignedIn,
	openProtonSession,
	PW_BROWSER_GONE,
	PW_NO_OPEN_TABS,
	ProtonSignedOutError,
	type PwRunner,
	protonLockPath,
	protonProfilePaths,
	protonPwRuntime,
	readSignedInMarker,
	runProtonSignIn,
	writeSignedInMarker,
} from "../src/inbox/proton-pw";
import { inboxCliHarness } from "./inbox-cli-harness";
import { ProtonRefreshPendingError } from "../src/inbox/proton-request-log";
import { notOpenMessage } from "../src/pw/core/client";
import { NO_OPEN_TABS_ERROR } from "../src/pw/core/tabs";

const SIGN_IN_COMMAND = "dg inbox proton sign-in";

function protonArgs(workspace: string): string[] {
	return ["load", "folders", "--provider", "protonmail", "--dir", workspace];
}

describe("inbox commands on a signed-out Proton pw profile", () => {
	test("exit 4 and name the sign-in command when no sign-in marker exists", async () => {
		const h = inboxCliHarness();
		try {
			const result = await h.run(protonArgs(h.workspace), {
				XDG_CACHE_HOME: `${h.cwd}/cache`,
			});
			expect(result.code, result.stderr).toBe(4);
			expect(result.stderr).toContain(SIGN_IN_COMMAND);
		} finally {
			h.cleanup();
		}
	});

	test("--ext skips the pw profile check and never names the sign-in command", async () => {
		const h = inboxCliHarness();
		try {
			const result = await h.run([...protonArgs(h.workspace), "--ext"], {
				XDG_CACHE_HOME: `${h.cwd}/cache`,
			});
			expect(result.code).not.toBe(4);
			expect(result.stderr).not.toContain(SIGN_IN_COMMAND);
		} finally {
			h.cleanup();
		}
	});

	test("profile set for a Proton profile is not blocked by the sign-in check", async () => {
		const h = inboxCliHarness();
		try {
			const result = await h.run(
				["profile", "set", "work", "--provider", "protonmail"],
				{ XDG_CACHE_HOME: `${h.cwd}/cache` },
			);
			expect(result.code, result.stderr).toBe(1);
			expect(result.stderr).toContain("Inbox profile or live mail access");
			expect(result.stderr).not.toContain(SIGN_IN_COMMAND);
		} finally {
			h.cleanup();
		}
	});

	test("Gmail and Outlook commands never mention the Proton sign-in command", async () => {
		const h = inboxCliHarness();
		try {
			for (const provider of ["gmail", "outlook"]) {
				const result = await h.run(
					["load", "folders", "--provider", provider, "--dir", h.workspace],
					{ XDG_CACHE_HOME: `${h.cwd}/cache` },
				);
				expect(result.code).not.toBe(4);
				expect(result.stderr).not.toContain(SIGN_IN_COMMAND);
			}
		} finally {
			h.cleanup();
		}
	});
});

describe("inbox proton command arguments", () => {
	test("proton with no arguments prints help and exits 0", async () => {
		const h = inboxCliHarness();
		try {
			const result = await h.run(["proton"]);
			expect(result.code, result.stderr).toBe(0);
			expect(result.stdout).toContain("inbox proton sign-in");
		} finally {
			h.cleanup();
		}
	});

	test("proton sign-in with an extra argument fails without opening a session", async () => {
		const h = inboxCliHarness();
		try {
			const result = await h.run(["proton", "sign-in", "extra-arg"]);
			expect(result.code).not.toBe(0);
			expect(result.stderr).toContain(SIGN_IN_COMMAND);
		} finally {
			h.cleanup();
		}
	});
});

function tempDataDir() {
	const dir = mkdtempSync(join(tmpdir(), "proton-pw-"));
	return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function recordingRunner(replies: Record<string, string> = {}) {
	const calls: string[][] = [];
	const run: PwRunner = async (argv) => {
		calls.push(argv);
		const key = Object.keys(replies).find((name) => argv.includes(name));
		return { code: 0, out: key ? replies[key]! : "", err: "" };
	};
	return { run, calls };
}

function instantTimers() {
	return spyOn(globalThis, "setTimeout").mockImplementation(((
		callback: () => void,
	) => {
		callback();
		return 0;
	}) as never);
}

const spec = (headless: boolean) => ({
	name: "inbox-proton",
	profileDir: "/data/dg/inbox/proton-profile",
	headless,
});

describe("proton-pw openProtonSession", () => {
	test("opens the named pw session on the Proton mail URL and honors headless", async () => {
		for (const headless of [true, false]) {
			const { run, calls } = recordingRunner();
			await openProtonSession(spec(headless), run);
			const open = calls[0]!;
			expect(open.slice(0, 2)).toEqual(["-s=inbox-proton", "open"]);
			expect(open).toContain("https://mail.proton.me");
			expect(open.includes("--headless")).toBe(headless);
			expect(open.includes("--windows")).toBe(isWSL());
			expect(open.includes("--profile")).toBe(!isWSL());
		}
	});

	test("sign-in and headless sessions pass identical placement arguments", async () => {
		const placements = [];
		for (const headless of [true, false]) {
			const { run, calls } = recordingRunner();
			await openProtonSession(spec(headless), run);
			placements.push(calls[0]!.filter((arg) => arg !== "--headless"));
		}
		expect(placements[0]).toEqual(placements[1]!);
	});

	test("opens the spec url when one is given", async () => {
		const { run, calls } = recordingRunner();
		await openProtonSession(
			{ ...spec(true), url: "https://mail.proton.me/u/1" },
			run,
		);
		expect(calls[0]).toContain("https://mail.proton.me/u/1");
		expect(calls[0]).not.toContain("https://mail.proton.me");
	});

	test("a failed navigation closes the browser this open started", async () => {
		const calls: string[][] = [];
		const run: PwRunner = async (argv) => {
			calls.push(argv);
			return argv.includes("open")
				? { code: 1, out: "", err: "### Error\nnet::ERR_TIMED_OUT" }
				: { code: 0, out: "", err: "" };
		};
		await expect(openProtonSession(spec(true), run)).rejects.toThrow(
			/ERR_TIMED_OUT|Error/,
		);
		expect(calls.at(-1)).toEqual(["-s=inbox-proton", "close"]);
	});

	test("shows the reason of a failed open and not the error heading", async () => {
		const run: PwRunner = async (argv) =>
			argv.includes("open")
				? { code: 1, out: "", err: "### Error\nthe list holds a site" }
				: { code: 0, out: "", err: "" };
		await expect(openProtonSession(spec(true), run)).rejects.toThrow(
			"Could not open the Proton pw profile: the list holds a site",
		);
	});

	test("a refused open leaves the existing session alone", async () => {
		const calls: string[][] = [];
		const run: PwRunner = async (argv) => {
			calls.push(argv);
			return {
				code: 1,
				out: "",
				err: "session 'inbox-proton' is open from /a (pid 7). Run 'pw -s=inbox-proton close' there or pick another -s=inbox-proton.",
			};
		};
		await expect(openProtonSession(spec(true), run)).rejects.toThrow(
			/is open from/,
		);
		expect(calls).toHaveLength(1);
	});

	test("a failed open reports the first stderr line", async () => {
		const run: PwRunner = async () => ({ code: 1, out: "", err: "boom\nmore" });
		await expect(openProtonSession(spec(true), run)).rejects.toThrow(/boom/);
	});

	test("observedHeaders keeps only uid, app version and locale", async () => {
		const listing = [
			"[GET] https://mail.proton.me/api/core/v4/users => [200] OK",
			"  Request headers:",
			"    x-pm-uid: fixture-uid",
			"    x-pm-appversion: web-mail@1.2.3",
			"    x-pm-locale: en_US",
			"    cookie: AUTH-secret=hunter2",
		].join("\n");
		const { run } = recordingRunner({ network: listing });
		const session = await openProtonSession(spec(true), run);
		const headers = await session.page.observedHeaders();
		expect(headers).toEqual({
			uid: "fixture-uid",
			appVersion: "web-mail@1.2.3",
			locale: "en_US",
		});
		expect(JSON.stringify(headers).toLowerCase()).not.toContain("hunter2");
	});

	test("observedHeaders refuses a log with two uids and clears it", async () => {
		const listing = [
			"[GET] https://mail.proton.me/api/core/v4/users => [200] OK",
			"  Request headers:",
			"    x-pm-uid: uid-account-0",
			"[GET] https://mail.proton.me/api/core/v4/users => [200] OK",
			"  Request headers:",
			"    x-pm-uid: uid-account-1",
		].join("\n");
		const { run, calls } = recordingRunner({ network: listing });
		const session = await openProtonSession(spec(true), run);
		expect(await session.page.observedHeaders()).toBeUndefined();
		expect(calls.filter((argv) => argv.includes("--clear"))).toHaveLength(1);
		expect(calls.at(-1)).toEqual(["-s=inbox-proton", "reload"]);
	});

	test("observedHeaders does not reload when a two-uid log cannot be cleared", async () => {
		const listing = [
			"[GET] https://mail.proton.me/api/core/v4/users => [200] OK",
			"  Request headers:",
			"    x-pm-uid: uid-account-0",
			"[GET] https://mail.proton.me/api/core/v4/users => [200] OK",
			"  Request headers:",
			"    x-pm-uid: uid-account-1",
		].join("\n");
		const calls: string[][] = [];
		const run: PwRunner = async (argv) => {
			calls.push(argv);
			if (argv.includes("--clear"))
				return { code: 1, out: "", err: "clear failed" };
			if (argv.includes("network"))
				return { code: 0, out: listing, err: "" };
			return { code: 0, out: "", err: "" };
		};
		const session = await openProtonSession(spec(true), run);
		await expect(session.page.observedHeaders()).rejects.toThrow(
			"Could not reset the Proton request log. code=1 err=clear failed",
		);
		expect(calls.some((argv) => argv.includes("reload"))).toBe(false);
	});

	test("observedHeaders does not clear a log with one repeated uid", async () => {
		const listing = [
			"[GET] https://mail.proton.me/api/core/v4/users => [200] OK",
			"  Request headers:",
			"    x-pm-uid: uid-account-0",
			"[GET] https://mail.proton.me/api/mail/v4/messages => [200] OK",
			"  Request headers:",
			"    x-pm-uid: uid-account-0",
		].join("\n");
		const { run, calls } = recordingRunner({ network: listing });
		const session = await openProtonSession(spec(true), run);
		expect((await session.page.observedHeaders())?.uid).toBe("uid-account-0");
		expect(calls.some((argv) => argv.includes("--clear"))).toBe(false);
		expect(calls.some((argv) => argv.includes("reload"))).toBe(false);
	});

	test("clearObservedHeaders empties the api request log, then reloads so the page makes fresh requests", async () => {
		let log = [
			"[GET] https://mail.proton.me/api/core/v4/users => [200] OK",
			"  Request headers:",
			"    x-pm-uid: uid-account-0",
		].join("\n");
		const fresh = [
			"[GET] https://mail.proton.me/api/core/v4/users => [200] OK",
			"  Request headers:",
			"    x-pm-uid: uid-account-1",
		].join("\n");
		const calls: string[][] = [];
		const run: PwRunner = async (argv) => {
			calls.push(argv);
			if (argv.includes("--clear")) log = "";
			else if (argv.includes("reload")) log = fresh;
			return {
				code: 0,
				out: argv.includes("network") && !argv.includes("--clear") ? log : "",
				err: "",
			};
		};
		const session = await openProtonSession(spec(true), run);
		await session.page.clearObservedHeaders();
		expect(calls.at(-2)).toContain("--clear");
		expect(calls.at(-1)).toEqual(["-s=inbox-proton", "reload"]);
		expect((await session.page.observedHeaders())?.uid).toBe("uid-account-1");
	});

	test("clearObservedHeaders rejects when pw cannot reload the page", async () => {
		const run: PwRunner = async (argv) =>
			argv.includes("reload")
				? { code: 1, out: "", err: "reload failed" }
				: { code: 0, out: "", err: "" };
		const session = await openProtonSession(spec(true), run);
		await expect(session.page.clearObservedHeaders()).rejects.toThrow(
			"Could not reset the Proton request log. code=1 err=reload failed",
		);
	});

	test("clearObservedHeaders rejects when pw cannot clear the log", async () => {
		const run: PwRunner = async (argv) =>
			argv.includes("--clear")
				? { code: 1, out: "", err: "clear failed" }
				: { code: 0, out: "", err: "" };
		const session = await openProtonSession(spec(true), run);
		await expect(session.page.clearObservedHeaders()).rejects.toThrow(
			"Could not reset the Proton request log. code=1 err=clear failed",
		);
	});

	test("observedHeaders is undefined before any Proton api request", async () => {
		const { run } = recordingRunner({ network: "" });
		const session = await openProtonSession(spec(true), run);
		expect(await session.page.observedHeaders()).toBeUndefined();
	});

	const request = (status: string, uid: string, extra: string[] = []) => [
		`[GET] https://mail.proton.me/api/core/v4/users${status}`,
		"  Request headers:",
		`    x-pm-uid: ${uid}`,
		...extra,
	];

	test("observedHeaders ignores api requests rejected with 401 before the session refresh", async () => {
		const listing = [
			...request(" => [401] Unauthorized", "fixture-uid"),
			...request(" => [403] Forbidden", "fixture-uid"),
		].join("\n");
		const { run, calls } = recordingRunner({ network: listing });
		const session = await openProtonSession(spec(true), run);
		expect(await session.page.observedHeaders()).toBeUndefined();
		expect(calls.some((argv) => argv.includes("--clear"))).toBe(false);
	});

	test("observedHeaders accepts the session once a request after the refresh succeeds", async () => {
		const listing = [
			...request(" => [401] Unauthorized", "fixture-uid", [
				"    x-pm-appversion: web-mail@0.0.1",
			]),
			"[POST] https://mail.proton.me/api/auth/refresh => [200] OK",
			"  Request headers:",
			"    x-pm-uid: fixture-uid",
			"    x-pm-appversion: web-mail@1.2.3",
			...request(" => [401] Unauthorized", "fixture-uid", [
				"    x-pm-appversion: web-mail@0.0.2",
			]),
		].join("\n");
		const { run } = recordingRunner({ network: listing });
		const session = await openProtonSession(spec(true), run);
		expect(await session.page.observedHeaders()).toEqual({
			uid: "fixture-uid",
			appVersion: "web-mail@1.2.3",
		});
	});

	test("observedHeaders ignores pending and failed api requests", async () => {
		const listing = [
			...request("", "fixture-uid"),
			...request(" => [FAILED] net::ERR_ABORTED", "fixture-uid"),
		].join("\n");
		const { run } = recordingRunner({ network: listing });
		const session = await openProtonSession(spec(true), run);
		expect(await session.page.observedHeaders()).toBeUndefined();
	});

	test("observedHeaders accepts a non-auth error response as an authenticated session", async () => {
		const listing = request(" => [422] Unprocessable Entity", "fixture-uid");
		const { run } = recordingRunner({ network: listing.join("\n") });
		const session = await openProtonSession(spec(true), run);
		expect((await session.page.observedHeaders())?.uid).toBe("fixture-uid");
	});

	test("observedHeaders keeps each accepted request's headers apart", async () => {
		const listing = [
			...request(" => [200] OK", "fixture-uid", [
				"    x-pm-appversion: web-mail@1.2.3",
			]),
			...request(" => [200] OK", "fixture-uid"),
		].join("\n");
		const { run } = recordingRunner({ network: listing });
		const session = await openProtonSession(spec(true), run);
		expect(await session.page.observedHeaders()).toEqual({
			uid: "fixture-uid",
			appVersion: "web-mail@1.2.3",
		});
	});

	test("observedHeaders lists only api request headers, and a two-uid log is cleared and reloaded", async () => {
		const listing = [
			...request(" => [200] OK", "uid-account-0"),
			...request(" => [200] OK", "uid-account-1"),
		].join("\n");
		const { run, calls } = recordingRunner({ network: listing });
		const session = await openProtonSession(spec(true), run);
		calls.length = 0;
		await session.page.observedHeaders();
		expect(calls).toEqual([
			[
				"-s=inbox-proton",
				"--raw",
				"network",
				"--request-headers",
				"--filter",
				"/api/",
			],
			["-s=inbox-proton", "--raw", "network", "--filter", "auth/refresh"],
			["-s=inbox-proton", "--raw", "network", "--filter", "/api/", "--clear"],
			["-s=inbox-proton", "reload"],
		]);
	});

	test("clearObservedHeaders waits for the page's own token refresh to finish before it reloads", async () => {
		const timers = instantTimers();
		try {
			const refresh = [
				"[POST] https://mail.proton.me/api/auth/refresh",
				"[POST] https://mail.proton.me/api/auth/refresh",
				"[POST] https://mail.proton.me/api/auth/refresh => [200] OK",
			];
			const calls: string[][] = [];
			const run: PwRunner = async (argv) => {
				calls.push(argv);
				const out = argv.includes("auth/refresh") ? refresh.shift()! : "";
				return { code: 0, out, err: "" };
			};
			const session = await openProtonSession(spec(true), run);
			calls.length = 0;
			await session.page.clearObservedHeaders();
			expect(calls.map((argv) => argv.at(-1))).toEqual([
				"auth/refresh",
				"auth/refresh",
				"auth/refresh",
				"--clear",
				"reload",
			]);
			expect(timers).toHaveBeenCalledTimes(2);
			expect(timers.mock.calls[0]?.[1]).toBe(250);
		} finally {
			timers.mockRestore();
		}
	});

	test("clearObservedHeaders gives up without a reload when a refresh stays pending for 20 checks", async () => {
		const timers = instantTimers();
		try {
			const calls: string[][] = [];
			const run: PwRunner = async (argv) => {
				calls.push(argv);
				const out = argv.includes("auth/refresh")
					? "[GET] https://mail.proton.me/api/core/v4/users => [200] OK\n[POST] https://mail.proton.me/api/auth/refresh"
					: "";
				return { code: 0, out, err: "" };
			};
			const session = await openProtonSession(spec(true), run);
			calls.length = 0;
			const error = await session.page.clearObservedHeaders().then(
				() => undefined,
				(caught: unknown) => caught,
			);
			expect(error).toBeInstanceOf(ProtonRefreshPendingError);
			expect(error).not.toBeInstanceOf(ProtonSignedOutError);
			expect((error as Error).message).toBe(
				"Proton Mail is still refreshing its session. The profile may still be signed in. Retry in a moment.",
			);
			expect(calls).toHaveLength(20);
			expect(calls.every((argv) => argv.includes("auth/refresh"))).toBe(true);
			expect(timers).toHaveBeenCalledTimes(19);
		} finally {
			timers.mockRestore();
		}
	});

	test("clearObservedHeaders treats a pending refresh with a query string as pending", async () => {
		const timers = instantTimers();
		try {
			const refresh = [
				"[POST] https://mail.proton.me/api/auth/refresh?Source=resume",
				"[POST] https://mail.proton.me/api/auth/refresh?Source=resume => [200] OK",
			];
			const calls: string[][] = [];
			const run: PwRunner = async (argv) => {
				calls.push(argv);
				const out = argv.includes("auth/refresh") ? refresh.shift()! : "";
				return { code: 0, out, err: "" };
			};
			const session = await openProtonSession(spec(true), run);
			calls.length = 0;
			await session.page.clearObservedHeaders();
			expect(calls.map((argv) => argv.at(-1))).toEqual([
				"auth/refresh",
				"auth/refresh",
				"--clear",
				"reload",
			]);
		} finally {
			timers.mockRestore();
		}
	});

	test("clearObservedHeaders does not reload when it cannot read the refresh request", async () => {
		const calls: string[][] = [];
		const run: PwRunner = async (argv) => {
			calls.push(argv);
			return argv.includes("auth/refresh")
				? { code: 1, out: "", err: "network failed" }
				: { code: 0, out: "", err: "" };
		};
		const session = await openProtonSession(spec(true), run);
		await expect(session.page.clearObservedHeaders()).rejects.toThrow(
			"Could not read the Proton request log. code=1 err=network failed",
		);
		expect(calls.some((argv) => argv.includes("reload"))).toBe(false);
	});

	test("observedHeaders rejects when a two-uid log cannot be reloaded", async () => {
		const listing = [
			...request(" => [200] OK", "uid-account-0"),
			...request(" => [200] OK", "uid-account-1"),
		].join("\n");
		const run: PwRunner = async (argv) => {
			if (argv.includes("reload"))
				return { code: 1, out: "", err: "reload failed" };
			return {
				code: 0,
				out: argv.includes("--clear") ? "" : listing,
				err: "",
			};
		};
		const session = await openProtonSession(spec(true), run);
		await expect(session.page.observedHeaders()).rejects.toThrow(
			"Could not reset the Proton request log. code=1 err=reload failed",
		);
	});

	test("observedHeaders still refuses two uids when one of them was rejected", async () => {
		const listing = [
			...request(" => [401] Unauthorized", "uid-account-0"),
			...request(" => [200] OK", "uid-account-1"),
		].join("\n");
		const { run, calls } = recordingRunner({ network: listing });
		const session = await openProtonSession(spec(true), run);
		expect(await session.page.observedHeaders()).toBeUndefined();
		expect(calls.filter((argv) => argv.includes("--clear"))).toHaveLength(1);
	});


	function evalDelays() {
		const delays: number[] = [];
		const timers = spyOn(globalThis, "setTimeout").mockImplementation(((
			callback: () => void,
			ms?: number,
		) => {
			delays.push(Number(ms));
			callback();
			return 0;
		}) as never);
		return {
			delays,
			restore: () => timers.mockRestore(),
		};
	}

	test("retries eval after a destroyed-context navigation error", async () => {
		const wait = evalDelays();
		let evals = 0;
		const run: PwRunner = async (argv) => {
			if (argv.includes("eval")) {
				evals += 1;
				if (evals === 1)
					return {
						code: 1,
						out: "",
						err: "evaluate: Execution context was destroyed, most likely because of a navigation",
					};
				return {
					code: 0,
					out: JSON.stringify("https://account.proton.me/mail"),
					err: "",
				};
			}
			return { code: 0, out: "", err: "" };
		};
		try {
			const session = await openProtonSession(spec(true), run);
			expect(await session.page.url()).toBe("https://account.proton.me/mail");
			expect(evals).toBe(2);
			expect(wait.delays).toEqual([300]);
		} finally {
			wait.restore();
		}
	});

	test("stops retrying eval after a non-navigation error and includes pw output", async () => {
		let evals = 0;
		const run: PwRunner = async (argv) => {
			if (argv.includes("eval")) {
				evals += 1;
				return { code: 1, out: "partial", err: "page crashed\nstack" };
			}
			return { code: 0, out: "", err: "" };
		};
		const session = await openProtonSession(spec(true), run);
		const error = await Promise.resolve(session.page.url()).then(
			() => undefined,
			(caught: unknown) => caught as Error,
		);
		expect(evals).toBe(1);
		expect(error?.message).toContain("Proton page evaluation failed.");
		expect(error?.message).toContain("code=1");
		expect(error?.message).toContain("err=page crashed");
		expect(error?.message).toContain("out=partial");
	});

	test("exhausted navigation retries still reject with the last pw error", async () => {
		const wait = evalDelays();
		let evals = 0;
		const run: PwRunner = async (argv) => {
			if (argv.includes("eval")) {
				evals += 1;
				return {
					code: 1,
					out: "",
					err: "evaluate: Execution context was destroyed, most likely because of a navigation",
				};
			}
			return { code: 0, out: "", err: "" };
		};
		try {
			const session = await openProtonSession(spec(true), run);
			const error = await Promise.resolve(session.page.url()).then(
				() => undefined,
				(caught: unknown) => caught as Error,
			);
			expect(evals).toBe(5);
			expect(wait.delays).toEqual([300, 300, 300, 300]);
			expect(error?.message).toContain("Proton page evaluation failed.");
			expect(error?.message).toContain(
				"Execution context was destroyed, most likely because of a navigation",
			);
		} finally {
			wait.restore();
		}
	});

	test("non-JSON pw eval output rejects instead of returning a value", async () => {
		const run: PwRunner = async (argv) => ({
			code: 0,
			out: argv.includes("eval") ? "not json {" : "",
			err: "",
		});
		const session = await openProtonSession(spec(true), run);
		await expect(session.page.url()).rejects.toThrow();
	});

	test("a failed pw close rejects instead of reporting success", async () => {
		const run: PwRunner = async (argv) =>
			argv.includes("close")
				? { code: 1, out: "", err: "close failed" }
				: { code: 0, out: "", err: "" };
		const session = await openProtonSession(spec(true), run);
		await expect(session.close()).rejects.toThrow(
			"Could not close the Proton pw session. code=1 err=close failed",
		);
	});

	test("a failed pw network listing rejects instead of reading as no headers", async () => {
		const run: PwRunner = async (argv) =>
			argv.includes("network")
				? { code: 1, out: "", err: "network failed" }
				: { code: 0, out: "", err: "" };
		const session = await openProtonSession(spec(true), run);
		await expect(session.page.observedHeaders()).rejects.toThrow(
			"Could not read the Proton request headers. code=1 err=network failed",
		);
	});

	test("reopen sends goto with the session url, so a closed tab comes back", async () => {
		for (const url of [undefined, "https://mail.proton.me/u/1"]) {
			const { run, calls } = recordingRunner();
			const session = await openProtonSession(
				{ ...spec(false), ...(url ? { url } : {}) },
				run,
			);
			await session.page.reopen?.();
			expect(calls.at(-1)).toEqual([
				"-s=inbox-proton",
				"goto",
				url ?? "https://mail.proton.me",
			]);
		}
	});

	test("a failed reopen rejects with the pw error", async () => {
		const run: PwRunner = async (argv) =>
			argv.includes("goto")
				? { code: 1, out: "", err: "net::ERR_ABORTED" }
				: { code: 0, out: "", err: "" };
		const session = await openProtonSession(spec(false), run);
		await expect(session.page.reopen?.()).rejects.toThrow(
			/Could not reopen the Proton tab\..*ERR_ABORTED/,
		);
	});

	test("close closes the pw session", async () => {
		const { run, calls } = recordingRunner();
		const session = await openProtonSession(spec(true), run);
		await session.close();
		expect(calls.at(-1)).toEqual(["-s=inbox-proton", "close"]);
	});
});

describe("proton-pw marker handling", () => {
	test("a header wait that times out keeps the sign-in marker", async () => {
		const data = tempDataDir();
		const timers = spyOn(globalThis, "setTimeout").mockImplementation(((
			callback: () => void,
		) => {
			callback();
			return 0;
		}) as never);
		try {
			writeSignedInMarker(data.dir);
			const runtime = protonPwRuntime(data.dir, async () => ({
				page: {
					url: () => "https://mail.proton.me/u/0/inbox",
					clearObservedHeaders: async () => {},
					observedHeaders: () => undefined,
					evaluate: async () => ({}),
				},
				close: async () => {},
			}));
			await expect(
				runtime.pwBrowserRequest({ operation: "list-folders" }),
			).rejects.toThrow(/did not finish loading a signed-in/);
			expect(existsSync(protonProfilePaths(data.dir).markerPath)).toBe(true);
		} finally {
			timers.mockRestore();
			data.cleanup();
		}
	});

	test("a saved session whose first launch gets 401 keeps the sign-in marker", async () => {
		const data = tempDataDir();
		const timers = instantTimers();
		try {
			writeSignedInMarker(data.dir);
			const headers = [undefined, undefined, { uid: "fixture-uid" }];
			const answers: unknown[] = [
				{ error: { code: "auth-expired", status: 401 } },
				{ hasMore: false },
			];
			const runtime = protonPwRuntime(data.dir, async () => ({
				page: {
					url: () => "https://mail.proton.me/u/0/inbox",
					clearObservedHeaders: async () => {},
					observedHeaders: () =>
						headers.length > 1 ? headers.shift() : headers[0],
					evaluate: async () => answers.shift(),
				},
				close: async () => {},
			}));
			await expect(
				runtime.pwBrowserRequest({ operation: "list-folders" }),
			).resolves.toEqual({ hasMore: false });
			await runtime.close();
			expect(existsSync(protonProfilePaths(data.dir).markerPath)).toBe(true);
		} finally {
			timers.mockRestore();
			data.cleanup();
		}
	});

	test("a page that left mail.proton.me clears the sign-in marker", async () => {
		const data = tempDataDir();
		const timers = instantTimers();
		try {
			writeSignedInMarker(data.dir);
			const runtime = protonPwRuntime(data.dir, async () => ({
				page: {
					url: () => "https://account.proton.me/login",
					clearObservedHeaders: async () => {},
					observedHeaders: () => undefined,
					evaluate: async () => ({}),
				},
				close: async () => {},
			}));
			await expect(
				runtime.pwBrowserRequest({ operation: "list-folders" }),
			).rejects.toBeInstanceOf(ProtonSignedOutError);
			expect(existsSync(protonProfilePaths(data.dir).markerPath)).toBe(false);
		} finally {
			timers.mockRestore();
			data.cleanup();
		}
	});
});


describe("proton-pw runProtonSignIn", () => {
	function signInSeam(url: string, uid: string | undefined) {
		let closed = 0;
		const opened: { headless: boolean }[] = [];
		const deps = {
			openSession: async (opening: { headless: boolean }) => {
				opened.push(opening);
				return {
					page: {
						url: () => url,
						clearObservedHeaders: async () => {},
						observedHeaders: () => (uid ? { uid } : undefined),
						evaluate: async () => ({}),
					},
					close: async () => void (closed += 1),
				};
			},
			sleep: async () => {},
			log: () => {},
		};
		return { deps, opened, closed: () => closed };
	}

	test("a signed-in saved session writes the marker headless and never opens a window", async () => {
		const data = tempDataDir();
		try {
			const { deps, opened, closed } = signInSeam(
				"https://mail.proton.me/u/0/inbox",
				"fixture-uid",
			);
			const lines: string[] = [];
			await runProtonSignIn(data.dir, {
				...deps,
				log: (line: string) => void lines.push(line),
			} as never);
			expect(opened).toEqual([expect.objectContaining({ headless: true })]);
			expect(existsSync(protonProfilePaths(data.dir).markerPath)).toBe(true);
			expect(closed()).toBe(1);
			expect(lines.join("\n")).toContain("still signed in");
			expect(lines.join("\n")).not.toContain("in the browser window");
		} finally {
			data.cleanup();
		}
	});

	test("a signed-out saved session opens a window and writes the marker once signed in", async () => {
		const data = tempDataDir();
		try {
			const opened: boolean[] = [];
			let closed = 0;
			await runProtonSignIn(data.dir, {
				openSession: async ({ headless }: { headless: boolean }) => {
					opened.push(headless);
					return {
						page: {
							url: () =>
								headless
									? "https://account.proton.me/login"
									: "https://mail.proton.me/u/0/inbox",
							clearObservedHeaders: async () => {},
							observedHeaders: () =>
								headless ? undefined : { uid: "fixture-uid" },
							evaluate: async () => ({}),
						},
						close: async () => void (closed += 1),
					};
				},
				sleep: async () => {},
				log: () => {},
			} as never);
			expect(opened).toEqual([true, false]);
			expect(closed).toBe(2);
			expect(existsSync(protonProfilePaths(data.dir).markerPath)).toBe(true);
		} finally {
			data.cleanup();
		}
	});

	/** A headless check that finds no session, then a headed window scripted by headedUrl. */
	function handBackSeam(
		headedUrl: () => string,
		options: { verifySignedIn?: boolean; headedCloseFails?: boolean } = {},
	) {
		const opened: boolean[] = [];
		const lines: string[] = [];
		let reopened = 0;
		let closed = 0;
		const deps = {
			openSession: async ({ headless }: { headless: boolean }) => {
				opened.push(headless);
				// Opens run check, window, check: a second headless open is the hand-back check.
				const verify = headless && opened.length > 1;
				const signedIn = verify ? options.verifySignedIn === true : !headless;
				return {
					page: {
						url: async () =>
							headless
								? signedIn
									? "https://mail.proton.me/u/0/inbox"
									: "https://account.proton.me/login"
								: headedUrl(),
						clearObservedHeaders: async () => {},
						observedHeaders: () => (signedIn ? { uid: "fixture-uid" } : undefined),
						evaluate: async () => ({}),
						reopen: async () => void (reopened += 1),
					},
					close: async () => {
						closed += 1;
						if (!headless && options.headedCloseFails)
							throw new Error(
								"Could not close the Proton pw session. code=1 err=Browser 'inbox-proton' is not open. Run: pw open out=",
							);
					},
				};
			},
			sleep: async () => {},
			log: (line: string) => void lines.push(line),
		};
		return {
			deps,
			opened,
			lines,
			reopened: () => reopened,
			closed: () => closed,
		};
	}

	const NO_OPEN_TABS =
		"Proton page evaluation failed. code=1 err=No open tabs. Run: pw goto <url> out=";
	const BROWSER_GONE =
		"Proton page evaluation failed. code=1 err=Browser 'inbox-proton' is not open. Run: pw open out=";

	test("a tab closed on hand-back is opened again and the sign-in is saved", async () => {
		const data = tempDataDir();
		try {
			const urls = [NO_OPEN_TABS, "https://mail.proton.me/u/0/inbox"];
			const seam = handBackSeam(() => {
				const next = urls.length > 1 ? urls.shift()! : urls[0]!;
				if (next === NO_OPEN_TABS) throw new Error(next);
				return next;
			});
			await runProtonSignIn(data.dir, seam.deps as never);
			expect(seam.reopened()).toBe(1);
			expect(seam.opened).toEqual([true, false]);
			expect(existsSync(protonProfilePaths(data.dir).markerPath)).toBe(true);
			expect(seam.lines.join("\n")).toContain("Opening Proton Mail again");
		} finally {
			data.cleanup();
		}
	});

	test("a tab closed over and over stops after three reopens without a marker", async () => {
		const data = tempDataDir();
		try {
			const seam = handBackSeam(() => {
				throw new Error(NO_OPEN_TABS);
			});
			await expect(
				runProtonSignIn(data.dir, seam.deps as never),
			).rejects.toThrow(/No open tabs/);
			expect(seam.reopened()).toBe(3);
			expect(existsSync(protonProfilePaths(data.dir).markerPath)).toBe(false);
		} finally {
			data.cleanup();
		}
	});

	test("a page error other than a closed tab is not retried", async () => {
		const data = tempDataDir();
		try {
			const seam = handBackSeam(() => {
				throw new Error("Proton page evaluation failed. code=1 err=boom out=");
			});
			await expect(
				runProtonSignIn(data.dir, seam.deps as never),
			).rejects.toThrow(/boom/);
			expect(seam.reopened()).toBe(0);
			expect(seam.opened).toEqual([true, false]);
		} finally {
			data.cleanup();
		}
	});

	test("a window closed on hand-back is checked headless and the sign-in is saved", async () => {
		const data = tempDataDir();
		try {
			const seam = handBackSeam(
				() => {
					throw new Error(BROWSER_GONE);
				},
				{ verifySignedIn: true, headedCloseFails: true },
			);
			await runProtonSignIn(data.dir, seam.deps as never);
			expect(seam.opened).toEqual([true, false, true]);
			expect(seam.closed()).toBe(3);
			expect(seam.reopened()).toBe(0);
			expect(existsSync(protonProfilePaths(data.dir).markerPath)).toBe(true);
			expect(seam.lines.join("\n")).toContain("sign-in window closed");
		} finally {
			data.cleanup();
		}
	});

	test("a closed last tab that took the browser down is checked headless and saved", async () => {
		const data = tempDataDir();
		try {
			const seam = handBackSeam(
				() => {
					throw new Error(NO_OPEN_TABS);
				},
				{ verifySignedIn: true, headedCloseFails: true },
			);
			const deps = {
				...seam.deps,
				openSession: async (opening: { headless: boolean }) => {
					const session = await seam.deps.openSession(opening);
					return {
						...session,
						page: {
							...session.page,
							reopen: async () => {
								throw new Error(
									"Could not reopen the Proton tab. code=1 err=Browser 'inbox-proton' is not open. Run: pw open out=",
								);
							},
						},
					};
				},
			};
			await runProtonSignIn(data.dir, deps as never);
			expect(seam.opened).toEqual([true, false, true]);
			expect(existsSync(protonProfilePaths(data.dir).markerPath)).toBe(true);
		} finally {
			data.cleanup();
		}
	});

	test("the hand-back patterns match the messages pw prints", () => {
		expect(PW_NO_OPEN_TABS.test(NO_OPEN_TABS_ERROR)).toBe(true);
		expect(PW_BROWSER_GONE.test(notOpenMessage("inbox-proton"))).toBe(true);
		expect(PW_BROWSER_GONE.test(NO_OPEN_TABS_ERROR)).toBe(false);
		expect(PW_NO_OPEN_TABS.test(notOpenMessage("inbox-proton"))).toBe(false);
	});

	test("a cancel during the sign-in window closes that window, writes no marker and frees the lock", async () => {
		const data = tempDataDir();
		try {
			let cancel: (() => Promise<void>) | undefined;
			const closedHeadless: boolean[] = [];
			const deps = {
				openSession: async ({ headless }: { headless: boolean }) => ({
					page: {
						url: () => "https://account.proton.me/login",
						clearObservedHeaders: async () => {},
						observedHeaders: () => undefined,
						evaluate: async () => ({}),
					},
					close: async () => {
						closedHeadless.push(headless);
						expect(existsSync(protonLockPath(data.dir))).toBe(true);
					},
				}),
				sleep: async (ms: number) => {
					// The headless check sleeps 500 ms; the window polls every 2 s.
					if (ms === 2_000) await cancel?.();
				},
				log: () => {},
				trapSignals: (onCancel: () => Promise<void>) => {
					cancel = onCancel;
					return () => {
						cancel = undefined;
					};
				},
			};
			await expect(runProtonSignIn(data.dir, deps as never)).rejects.toThrow(
				/canceled/,
			);
			expect(closedHeadless).toEqual([true, false]);
			expect(existsSync(protonProfilePaths(data.dir).markerPath)).toBe(false);
			expect(existsSync(protonLockPath(data.dir))).toBe(false);
		} finally {
			data.cleanup();
		}
	});

	test("a failed close of the sign-in window writes no marker and frees the lock", async () => {
		const data = tempDataDir();
		try {
			const lines: string[] = [];
			await expect(
				runProtonSignIn(data.dir, {
					openSession: async ({ headless }: { headless: boolean }) => ({
						page: {
							url: () =>
								headless
									? "https://account.proton.me/login"
									: "https://mail.proton.me/u/0/inbox",
							clearObservedHeaders: async () => {},
							observedHeaders: () =>
								headless ? undefined : { uid: "fixture-uid" },
							evaluate: async () => ({}),
						},
						close: async () => {
							if (!headless)
								throw new Error("Could not close the Proton pw session.");
						},
					}),
					sleep: async () => {},
					log: (line: string) => void lines.push(line),
				} as never),
			).rejects.toThrow("Could not close the Proton pw session.");
			expect(existsSync(protonProfilePaths(data.dir).markerPath)).toBe(false);
			expect(existsSync(protonLockPath(data.dir))).toBe(false);
			expect(lines.join("\n")).not.toContain("profile is saved");
		} finally {
			data.cleanup();
		}
	});

	test("a window closed before the sign-in finished writes no marker and says to run it again", async () => {
		const data = tempDataDir();
		try {
			const seam = handBackSeam(() => {
				throw new Error(BROWSER_GONE);
			});
			await expect(
				runProtonSignIn(data.dir, seam.deps as never),
			).rejects.toThrow(
				/closed before Proton Mail finished signing in\. Run dg inbox proton sign-in again/,
			);
			expect(seam.opened).toEqual([true, false, true]);
			expect(existsSync(protonProfilePaths(data.dir).markerPath)).toBe(false);
		} finally {
			data.cleanup();
		}
	});

	test("the saved-session check gives up after 40 reads", async () => {
		const data = tempDataDir();
		try {
			let reads = 0;
			let headedOpened = false;
			await expect(
				runProtonSignIn(data.dir, {
					openSession: async ({ headless }: { headless: boolean }) => {
						if (!headless) headedOpened = true;
						return {
							page: {
								url: () => {
									if (headless) reads += 1;
									return "https://account.proton.me/login";
								},
								clearObservedHeaders: async () => {},
								observedHeaders: () => undefined,
								evaluate: async () => ({}),
							},
							close: async () => {},
						};
					},
					sleep: async () => {},
					log: () => {},
					timeoutMs: 0,
				} as never),
			).rejects.toThrow(/timed out/);
			expect(reads).toBe(40);
			expect(headedOpened).toBe(true);
		} finally {
			data.cleanup();
		}
	});

	test("a failed close after sign-in writes no marker and reports no saved profile", async () => {
		const data = tempDataDir();
		try {
			const { deps } = signInSeam(
				"https://mail.proton.me/u/0/inbox",
				"fixture-uid",
			);
			const lines: string[] = [];
			const failing = {
				...deps,
				log: (line: string) => void lines.push(line),
				openSession: async (opening: { headless: boolean }) => ({
					...(await deps.openSession(opening)),
					close: async () => {
						throw new Error("Could not close the Proton pw session.");
					},
				}),
			};
			await expect(runProtonSignIn(data.dir, failing as never)).rejects.toThrow(
				"Could not close the Proton pw session.",
			);
			expect(existsSync(protonProfilePaths(data.dir).markerPath)).toBe(false);
			expect(lines.join("\n")).not.toContain("profile is saved");
		} finally {
			data.cleanup();
		}
	});


	test("a failed close after a sign-in error keeps the original error", async () => {
		const data = tempDataDir();
		try {
			const lines: string[] = [];
			const deps = {
				openSession: async () => ({
					page: {
						url: async () => {
							throw new Error(
								"Proton page evaluation failed. code=1 err=evaluate: Execution context was destroyed out=",
							);
						},
						clearObservedHeaders: async () => {},
						observedHeaders: async () => undefined,
						evaluate: async () => ({}),
					},
					close: async () => {
						throw new Error("Could not close the Proton pw session.");
					},
				}),
				sleep: async () => {},
				log: (line: string) => void lines.push(line),
			};
			const error = await runProtonSignIn(data.dir, deps as never).then(
				() => undefined,
				(caught: unknown) => caught as Error,
			);
			expect(error?.message).toContain("Proton page evaluation failed.");
			expect(error?.message).not.toContain("Could not close the Proton pw session.");
			expect(existsSync(protonProfilePaths(data.dir).markerPath)).toBe(false);
			expect(lines.join("\n")).not.toContain("profile is saved");
		} finally {
			data.cleanup();
		}
	});

	test("times out without a marker and still closes the session", async () => {
		const data = tempDataDir();
		try {
			const { deps, closed } = signInSeam(
				"https://account.proton.me/login",
				undefined,
			);
			await expect(
				runProtonSignIn(data.dir, { ...deps, timeoutMs: 0 } as never),
			).rejects.toThrow(/dg inbox proton sign-in/);
			expect(existsSync(protonProfilePaths(data.dir).markerPath)).toBe(false);
			expect(closed()).toBe(2);
		} finally {
			data.cleanup();
		}
	});
});

describe("proton-pw protonPwRuntime", () => {
	test("rejects with exit 4 before opening any session when the marker is missing", async () => {
		const data = tempDataDir();
		try {
			const runtime = protonPwRuntime(data.dir);
			const error = await runtime
				.pwBrowserRequest({ operation: "list-folders" })
				.then(
					() => undefined,
					(caught: unknown) => caught,
				);
			expect(error).toBeInstanceOf(ProtonSignedOutError);
			expect((error as ProtonSignedOutError).exitCode).toBe(4);
			await runtime.close();
		} finally {
			data.cleanup();
		}
	});

	test("writeSignedInMarker records the profile location and the time", () => {
		const data = tempDataDir();
		try {
			writeSignedInMarker(data.dir, "windows");
			expect(readSignedInMarker(data.dir)).toEqual({
				signedInAt: expect.any(String),
				profile: "windows",
			});
			writeSignedInMarker(data.dir, "local");
			expect(readSignedInMarker(data.dir)?.profile).toBe("local");
		} finally {
			data.cleanup();
		}
	});

	test("readSignedInMarker tolerates a marker without a profile location", () => {
		const data = tempDataDir();
		try {
			const { markerPath } = protonProfilePaths(data.dir);
			mkdirSync(dirname(markerPath), { recursive: true });
			writeFileSync(
				markerPath,
				JSON.stringify({ signedInAt: "2026-11-01T00:00:00Z" }),
			);
			expect(readSignedInMarker(data.dir)).toEqual({
				signedInAt: "2026-11-01T00:00:00Z",
			});
		} finally {
			data.cleanup();
		}
	});

	test.each([["not json"], ["null"], ["[]"], ['"text"']])(
		"a damaged marker %p counts as signed out",
		(content) => {
			const data = tempDataDir();
			try {
				const { markerPath } = protonProfilePaths(data.dir);
				mkdirSync(dirname(markerPath), { recursive: true });
				writeFileSync(markerPath, content);
				expect(readSignedInMarker(data.dir)).toBeUndefined();
				expect(isProtonSignedIn(data.dir)).toBe(false);
				expect(() => assertProtonSignedIn(data.dir)).toThrow(
					ProtonSignedOutError,
				);
			} finally {
				data.cleanup();
			}
		},
	);

	test("sign-in records the profile location of this host", async () => {
		const data = tempDataDir();
		try {
			await runProtonSignIn(data.dir, {
				openSession: async () => ({
					page: {
						url: () => "https://mail.proton.me/u/0/inbox",
						clearObservedHeaders: async () => {},
						observedHeaders: () => ({ uid: "fixture-uid" }),
						evaluate: async () => ({}),
					},
					close: async () => {},
				}),
				sleep: async () => {},
				log: () => {},
			});
			expect(readSignedInMarker(data.dir)?.profile).toBe(
				isWSL() ? "windows" : "local",
			);
		} finally {
			data.cleanup();
		}
	});

	test("writeSignedInMarker leaves no temporary file next to the marker", () => {
		const data = tempDataDir();
		try {
			writeSignedInMarker(data.dir);
			const { markerPath } = protonProfilePaths(data.dir);
			expect(existsSync(markerPath)).toBe(true);
			expect(existsSync(`${markerPath}.${process.pid}.tmp`)).toBe(false);
		} finally {
			data.cleanup();
		}
	});
});

describe("proton-pw sign-in origins", () => {
	test("accepts a user who landed on mail.protonmail.com", async () => {
		const data = tempDataDir();
		try {
			await runProtonSignIn(data.dir, {
				openSession: async () => ({
					page: {
						url: () => "https://mail.protonmail.com/u/0/inbox",
						clearObservedHeaders: async () => {},
						observedHeaders: () => ({ uid: "fixture-uid" }),
						evaluate: async () => ({}),
					},
					close: async () => {},
				}),
				sleep: async () => {},
				log: () => {},
			});
			expect(existsSync(protonProfilePaths(data.dir).markerPath)).toBe(true);
		} finally {
			data.cleanup();
		}
	});
});

describe("proton-pw session lock", () => {
	const fixturePage = {
		url: () => "https://mail.proton.me/u/0/inbox",
		clearObservedHeaders: async () => {},
		observedHeaders: () => ({ uid: "fixture-uid" }),
		evaluate: async () => ({ hasMore: false }),
	};

	test("a second runtime refuses while the first holds the session, then proceeds after close", async () => {
		const data = tempDataDir();
		try {
			writeSignedInMarker(data.dir);
			let closed = 0;
			const open = async () => ({
				page: fixturePage,
				close: async () => void (closed += 1),
			});
			const first = protonPwRuntime(data.dir, open);
			const second = protonPwRuntime(data.dir, open);
			await first.pwBrowserRequest({ operation: "list-folders" });
			await expect(
				second.pwBrowserRequest({ operation: "list-folders" }),
			).rejects.toThrow(
				/Another inbox command .* is using the Proton pw session/,
			);
			await second.close();
			expect(closed).toBe(0);
			await first.close();
			expect(closed).toBe(1);
			expect(existsSync(protonLockPath(data.dir))).toBe(false);
			await second.pwBrowserRequest({ operation: "list-folders" });
			await second.close();
		} finally {
			data.cleanup();
		}
	});

	test("concurrent closes keep the lock until the browser has closed", async () => {
		const data = tempDataDir();
		try {
			writeSignedInMarker(data.dir);
			let finishClose: (() => void) | undefined;
			const runtime = protonPwRuntime(data.dir, async () => ({
				page: fixturePage,
				close: () =>
					new Promise<void>((resolve) => {
						finishClose = resolve;
					}),
			}));
			await runtime.pwBrowserRequest({ operation: "list-folders" });
			const first = runtime.close();
			const second = runtime.close();
			await Bun.sleep(5);
			expect(existsSync(protonLockPath(data.dir))).toBe(true);
			finishClose?.();
			await Promise.all([first, second]);
			expect(existsSync(protonLockPath(data.dir))).toBe(false);
		} finally {
			data.cleanup();
		}
	});

	test("a lock left by a dead process is taken over", () => {
		const data = tempDataDir();
		try {
			const lockPath = protonLockPath(data.dir);
			mkdirSync(dirname(lockPath), { recursive: true });
			writeFileSync(lockPath, "2147483646");
			const release = acquireProtonLock(data.dir);
			release();
			expect(existsSync(lockPath)).toBe(false);
		} finally {
			data.cleanup();
		}
	});

	test("a live reclaimer blocks a stale takeover and leaves the stale lock", () => {
		const data = tempDataDir();
		try {
			const lockPath = protonLockPath(data.dir);
			mkdirSync(dirname(lockPath), { recursive: true });
			writeFileSync(lockPath, "2147483646");
			writeFileSync(`${lockPath}.reclaim`, String(process.pid));
			expect(() => acquireProtonLock(data.dir)).toThrow(
				/is using the Proton pw session/,
			);
			expect(existsSync(lockPath)).toBe(true);
		} finally {
			data.cleanup();
		}
	});

	test("a dead reclaimer and an unreadable lock are both taken over", () => {
		const data = tempDataDir();
		try {
			const lockPath = protonLockPath(data.dir);
			mkdirSync(dirname(lockPath), { recursive: true });
			writeFileSync(lockPath, "not a pid");
			writeFileSync(`${lockPath}.reclaim`, "2147483646");
			const release = acquireProtonLock(data.dir);
			expect(existsSync(`${lockPath}.reclaim`)).toBe(false);
			release();
			expect(existsSync(lockPath)).toBe(false);
		} finally {
			data.cleanup();
		}
	});

	test("sign-in refuses while another command holds the session and opens nothing", async () => {
		const data = tempDataDir();
		const release = acquireProtonLock(data.dir);
		try {
			let opened = 0;
			const deps = {
				openSession: async () => {
					opened += 1;
					return { page: fixturePage, close: async () => {} };
				},
				sleep: async () => {},
				log: () => {},
			};
			await expect(runProtonSignIn(data.dir, deps as never)).rejects.toThrow(
				/is using the Proton pw session/,
			);
			expect(opened).toBe(0);
		} finally {
			release();
			data.cleanup();
		}
	});

	test("a canceled sign-in holds the lock until the browser has closed", async () => {
		const data = tempDataDir();
		try {
			let cancel: (() => Promise<void>) | undefined;
			let finishClose: (() => void) | undefined;
			const lockHeldDuringClose: boolean[] = [];
			const deps = {
				openSession: async () => ({
					page: {
						url: () => "https://account.proton.me/login",
						clearObservedHeaders: async () => {},
						observedHeaders: () => undefined,
						evaluate: async () => ({}),
					},
					close: () =>
						new Promise<void>((resolve) => {
							lockHeldDuringClose.push(existsSync(protonLockPath(data.dir)));
							finishClose = resolve;
						}),
				}),
				sleep: async () => {
					void cancel?.();
				},
				log: () => {},
				trapSignals: (onCancel: () => Promise<void>) => {
					cancel = onCancel;
					return () => {
						cancel = undefined;
					};
				},
			};
			const signIn = runProtonSignIn(data.dir, deps as never).catch(
				(error: unknown) => error,
			);
			while (!finishClose) await Bun.sleep(1);
			await Bun.sleep(5);
			expect(existsSync(protonLockPath(data.dir))).toBe(true);
			finishClose();
			expect(String(await signIn)).toContain("canceled");
			expect(lockHeldDuringClose).toEqual([true]);
			expect(existsSync(protonLockPath(data.dir))).toBe(false);
		} finally {
			data.cleanup();
		}
	});

	test("a canceled sign-in closes the browser, writes no marker and frees the lock", async () => {
		const data = tempDataDir();
		try {
			let cancel: (() => Promise<void>) | undefined;
			let closed = 0;
			const deps = {
				openSession: async () => ({
					page: {
						url: () => "https://account.proton.me/login",
						clearObservedHeaders: async () => {},
						observedHeaders: () => undefined,
						evaluate: async () => ({}),
					},
					close: async () => void (closed += 1),
				}),
				sleep: async () => {
					await cancel?.();
				},
				log: () => {},
				trapSignals: (onCancel: () => Promise<void>) => {
					cancel = onCancel;
					return () => {
						cancel = undefined;
					};
				},
			};
			await expect(runProtonSignIn(data.dir, deps as never)).rejects.toThrow(
				/canceled/,
			);
			expect(closed).toBe(1);
			expect(existsSync(protonProfilePaths(data.dir).markerPath)).toBe(false);
			expect(existsSync(protonLockPath(data.dir))).toBe(false);
		} finally {
			data.cleanup();
		}
	});
});
