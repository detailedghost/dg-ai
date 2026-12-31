import { describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PHI_HIDDEN } from "@dg/common";
import type { BrowserContext, Page } from "playwright-core";
import {
	attach,
	BLOCKED_DOWNLOAD_NOTICE,
	levelOf,
	meetsLevel,
	safeExtension,
} from "../../../src/pw/core/events";
import { deleteLeftovers, recordSaved } from "../../../src/pw/core/files";
import { learnOpener, phiOrigin } from "../../../src/pw/core/phi";
import { useTempScratch } from "../../../src/pw/test-support";

class FakeTab extends EventEmitter {
	address = "https://a.test/";
	readonly main = { url: () => this.address };
	shown: string[] = [];

	mainFrame() {
		return this.main;
	}

	url(): string {
		return this.shown[0] ?? "https://ok.test/";
	}

	frames() {
		return this.shown.map((address) => ({ url: () => address }));
	}

	readonly request = (navigation: boolean, id: string) =>
		this.emit("request", {
			id,
			url: () => `https://ok.test/${id}`,
			isNavigationRequest: () => navigation,
			serviceWorker: () => null,
			frame: () => this.main,
		});

	answer(status: number, frame: unknown = this.main, id = "") {
		const request = { url: () => `https://ok.test/${id}`, isNavigationRequest: () => true, frame: () => frame };
		this.emit("response", { status: () => status, request: () => request });
		return request;
	}

	commit(address: string): void {
		this.address = address;
		this.emit("framenavigated", this.main);
	}

	log(type: string, text: string, source = ""): void {
		this.emit("console", { type: () => type, text: () => text, location: () => ({ url: source, lineNumber: 0, columnNumber: 0 }) });
	}
}

const scratch = useTempScratch();

function setup(outputDir = "/tmp", listed: (url: string) => boolean = () => false) {
	const context = new EventEmitter() as EventEmitter & { pages(): Page[] };
	const existing = new FakeTab();
	context.pages = () => [existing as unknown as Page];
	const events = attach(context as unknown as BrowserContext, outputDir, listed);
	return {
		context,
		existing,
		events,
		asPage: (tab: FakeTab) => tab as unknown as Page,
	};
}

describe("document", () => {
	test("is the answer of the last main document, and nothing while a new one did not answer", () => {
		const { existing, events, asPage } = setup();
		const status = () => events.document(asPage(existing))?.status();
		expect(status()).toBeUndefined();
		existing.request(true, "a");
		existing.answer(429);
		existing.answer(200, {});
		existing.request(false, "image");
		existing.emit("framenavigated", existing.main);
		expect(status()).toBe(429);
		existing.request(true, "b");
		expect(status()).toBeUndefined();
		existing.answer(200);
		expect(status()).toBe(200);
	});

	test("is nothing after another tab opened, also when that tab closed again", () => {
		const { context, existing, events, asPage } = setup();
		existing.request(true, "a");
		existing.answer(403);
		context.emit("page", new FakeTab());
		expect(events.document(asPage(existing))).toBeUndefined();
	});

	test("refusedOpenedTab is on for a page whose 403 document opened a tab, until that page loads again, and off for the tab", () => {
		const { context, existing, events, asPage } = setup();
		const popup = new FakeTab();
		const on = (page?: FakeTab) => events.refusedOpenedTab(page && asPage(page));
		existing.request(true, "a");
		existing.answer(200);
		context.emit("page", new FakeTab());
		expect(on(existing)).toBe(false);
		existing.request(true, "b");
		existing.answer(403);
		expect(on(existing)).toBe(false);
		context.emit("page", popup);
		context.emit("page", new FakeTab());
		expect([on(existing), on(popup), on()]).toEqual([true, false, true]);
		popup.request(true, "p");
		expect(on(existing)).toBe(true);
		existing.request(true, "c");
		const next = existing.answer(200, existing.main, "c");
		existing.commit("https://ok.test/c#part");
		existing.emit("requestfinished", next);
		expect([on(existing), on()]).toEqual([false, false]);
	});

	describe("refusedOpenedTab after a 403 document opened a tab", () => {
		const refused = () => {
			const { context, existing, events, asPage } = setup();
			existing.request(true, "refused");
			const first = existing.answer(403, existing.main, "refused");
			existing.commit("https://ok.test/refused");
			context.emit("page", new FakeTab());
			return { existing, first, on: () => events.refusedOpenedTab(asPage(existing)) };
		};

		test("stays on while a new document has no answer, and after a move inside the 403 document", () => {
			const { existing, on } = refused();
			existing.request(true, "slow");
			expect(on()).toBe(true);
			existing.commit("https://ok.test/refused#part");
			expect(on()).toBe(true);
		});

		test("stays on after an answer that brings no document, such as a 204 or a download", () => {
			for (const id of ["empty", "refused"]) {
				const { existing, on } = refused();
				existing.request(true, id);
				const request = existing.answer(204, existing.main, id);
				expect(on()).toBe(true);
				existing.emit("requestfailed", request);
				existing.commit("https://ok.test/refused#part");
				expect(on()).toBe(true);
			}
		});

		test("goes off when the 403 document still loads and its request fails just before the new document shows", () => {
			const { existing, first, on } = refused();
			existing.request(true, "next");
			const next = existing.answer(200, existing.main, "next");
			existing.emit("requestfailed", first);
			existing.commit("https://ok.test/next");
			existing.emit("requestfinished", next);
			expect(on()).toBe(false);
		});

		test("goes off when the same address loads another document", () => {
			const { existing, on } = refused();
			existing.request(true, "refused");
			const again = existing.answer(200, existing.main, "refused");
			existing.commit("https://ok.test/refused");
			existing.emit("requestfinished", again);
			expect(on()).toBe(false);
		});

		test("stays on when the 403 document moves itself to the address that answers, and that answer brings no document", () => {
			for (const id of ["refused", "other"]) {
				const { existing, on } = refused();
				existing.request(true, id);
				const answered = existing.answer(200, existing.main, id);
				existing.commit(`https://ok.test/${id}#part`);
				existing.emit("requestfailed", answered);
				expect(on()).toBe(true);
			}
		});

		test("goes off when a page with no server, such as the error page of the browser, replaces it", () => {
			const { existing, on } = refused();
			existing.request(true, "down");
			existing.commit("chrome-error://chromewebdata/");
			expect(on()).toBe(false);
		});

		test("stays on when the tab opened between the 403 answer and its document", () => {
			const { context, existing, events, asPage } = setup();
			existing.request(true, "refused");
			const request = existing.answer(403, existing.main, "refused");
			context.emit("page", new FakeTab());
			existing.commit("https://ok.test/refused");
			existing.emit("requestfinished", request);
			expect(events.refusedOpenedTab(asPage(existing))).toBe(true);
		});
	});

	test("rateLimited stays on after a 429 of a main document, also of a tab that has no page yet, and not for a frame", () => {
		const response = (status: number, frame: () => unknown, navigation = true) => ({ status: () => status, request: () => ({ isNavigationRequest: () => navigation, frame }) });
		const main = () => ({ parentFrame: () => null });
		const opening = () => {
			throw new Error("Frame for this navigation request is not available");
		};
		for (const frame of [main, opening]) {
			const { context, events } = setup();
			context.emit("response", response(200, main));
			context.emit("response", response(429, () => ({ parentFrame: main })));
			context.emit("response", response(429, main, false));
			expect(events.rateLimited()).toBe(false);
			context.emit("response", response(429, frame));
			context.emit("response", response(200, main));
			expect(events.rateLimited()).toBe(true);
		}
	});

	test("is nothing on a page that no server answered", () => {
		const { existing, events, asPage } = setup();
		existing.answer(429);
		existing.address = "about:blank";
		existing.emit("framenavigated", existing.main);
		expect(events.document(asPage(existing))).toBeUndefined();
	});
});

describe("attach", () => {
	test("buffers console entries per tab and clears them on drain", () => {
		const { existing, events, asPage } = setup();
		existing.log("log", "hello");
		existing.log("error", "bad");
		expect(events.drain(asPage(existing))).toEqual([
			{ type: "log", text: "hello" },
			{ type: "error", text: "bad" },
		]);
		expect(events.drain(asPage(existing))).toEqual([]);
	});

	test("counts errors and warnings, including uncaught page errors", () => {
		const { existing, events, asPage } = setup();
		existing.log("warning", "w");
		existing.log("error", "e");
		existing.emit("pageerror", new Error("thrown"));
		expect(events.totals(asPage(existing))).toEqual({ errors: 2, warnings: 1 });
	});

	test("resets the totals on a main-frame navigation but not on a subframe", () => {
		const { existing, events, asPage } = setup();
		existing.log("error", "e");
		existing.emit("framenavigated", {});
		expect(events.totals(asPage(existing)).errors).toBe(1);
		existing.emit("framenavigated", existing.main);
		expect(events.totals(asPage(existing))).toEqual({ errors: 0, warnings: 0 });
	});

	test("tracks pages opened after attach separately", () => {
		const { context, existing, events, asPage } = setup();
		const popup = new FakeTab();
		context.emit("page", popup);
		popup.log("log", "from popup");
		expect(events.drain(asPage(existing))).toEqual([]);
		expect(events.drain(asPage(popup))).toEqual([
			{ type: "log", text: "from popup" },
		]);
	});
});

describe("console levels", () => {
	test("collapses Playwright console types into four levels", () => {
		expect(["log", "dir", "table", "trace", "info"].map(levelOf)).toEqual([
			"info",
			"info",
			"info",
			"info",
			"info",
		]);
		expect([
			levelOf("error"),
			levelOf("assert"),
			levelOf("warning"),
			levelOf("debug"),
		]).toEqual(["error", "error", "warning", "debug"]);
	});

	test("a level includes the more severe ones", () => {
		const types = ["error", "warning", "log", "debug"];
		const shown = (min: "error" | "warning" | "info" | "debug") =>
			types.filter((type) => meetsLevel({ type, text: "" }, min));
		expect(shown("warning")).toEqual(["error", "warning"]);
		expect(shown("info")).toEqual(["error", "warning", "log"]);
		expect(shown("debug")).toEqual(types);
	});
});

describe("retained buffers", () => {
	test("console keeps entries after a drain and clears on request", () => {
		const { existing, events, asPage } = setup();
		existing.log("log", "a");
		events.drain(asPage(existing));
		expect(events.console(asPage(existing))).toEqual([
			{ type: "log", text: "a" },
		]);
		events.clearConsole(asPage(existing));
		expect(events.console(asPage(existing))).toEqual([]);
		expect(events.totals(asPage(existing))).toEqual({ errors: 0, warnings: 0 });
	});

	test("a main-frame navigation clears the retained console", () => {
		const { existing, events, asPage } = setup();
		existing.log("log", "old");
		existing.emit("framenavigated", existing.main);
		expect(events.console(asPage(existing))).toEqual([]);
	});

	test("a navigation request starts a fresh request list", () => {
		const { existing, events, asPage } = setup();
		existing.request(false, "a");
		existing.request(true, "page");
		existing.request(false, "b");
		expect(
			events
				.requests(asPage(existing))
				.map((request) => (request as unknown as { id: string }).id),
		).toEqual(["page", "b"]);
		events.clearRequests(asPage(existing));
		expect(events.requests(asPage(existing))).toEqual([]);
	});
});

describe("modal state", () => {
	const dialog = {
		type: () => "confirm",
		message: () => "Delete?\nsecond line",
	};

	test("stashes a dialog and lists it with the commands that handle it", () => {
		const { existing, events, asPage } = setup();
		existing.emit("dialog", dialog);
		expect(events.hasDialog(asPage(existing))).toBe(true);
		expect(events.modal(asPage(existing))).toEqual([
			'- ["confirm" dialog with message "Delete?"]: can be handled by the "dialog-accept" or "dialog-dismiss" command',
		]);
		expect(events.takeDialog(asPage(existing))).toBe(dialog as never);
		expect(events.modal(asPage(existing))).toEqual([]);
	});

	test("stashes a file chooser until it is taken", () => {
		const { existing, events, asPage } = setup();
		const chooser = {};
		existing.emit("filechooser", chooser);
		expect(events.hasChooser(asPage(existing))).toBe(true);
		expect(events.modal(asPage(existing))).toEqual([
			'- [File chooser]: can be handled by the "upload" command',
		]);
		expect(events.takeChooser(asPage(existing))).toBe(chooser as never);
		expect(events.hasChooser(asPage(existing))).toBe(false);
	});

	test("puts back the file chooser from before, and drops one that opened later", () => {
		const { existing, events, asPage } = setup();
		const restoreNone = events.hideEvents(asPage(existing));
		const before = {};
		existing.emit("filechooser", before);
		const restoreFirst = events.hideEvents(asPage(existing));
		existing.emit("filechooser", {});

		restoreFirst();
		expect(events.takeChooser(asPage(existing))).toBe(before as never);

		existing.emit("filechooser", {});
		restoreNone();
		expect(events.hasChooser(asPage(existing))).toBe(false);
	});

	test("watchDialog resolves when a dialog opens, and at once when one is already pending", async () => {
		const { existing, events, asPage } = setup();
		const watch = events.watchDialog(asPage(existing));
		let opened = false;
		void watch.opened.then(() => {
			opened = true;
		});
		await Promise.resolve();
		expect(opened).toBe(false);
		existing.emit("dialog", dialog);
		await watch.opened;
		watch.dispose();
		await events.watchDialog(asPage(existing)).opened;
	});
});

describe("downloads", () => {
	test("saves a download to the output directory and reports it once", async () => {
		const { existing, events, asPage } = setup(scratch.dir);
		const recorder = recordSaved();
		const saved: string[] = [];
		existing.emit("download", {
			suggestedFilename: () => "report.csv",
			url: () => "http://ok.test/report.csv",
			saveAs: async (file: string) => {
				saved.push(path.join(scratch.dir, path.basename(file)));
				writeFileSync(file, "a,b");
			},
		});
		await new Promise((resolve) => setTimeout(resolve, 5));
		expect(saved[0]).toStartWith(`${scratch.dir}/download-`);
		recorder.stop();
		expect(recorder.files()).toEqual(saved);
		expect(statSync(saved[0] as string).mode & 0o777).toBe(0o600);
		expect(events.drainNotices(asPage(existing))).toEqual([
			`- Downloaded report.csv to ${saved[0]}`,
		]);
		expect(events.drainNotices(asPage(existing))).toEqual([]);
	});

	test("leaves the copy of the browser after a save, so a script can save it too, until its address joins the list", async () => {
		let on = false;
		const { existing, events } = setup(scratch.dir, () => on);
		const copy = path.join(scratch.dir, "browser-copy");
		writeFileSync(copy, "a,b");
		existing.emit("download", {
			suggestedFilename: () => "report.csv",
			url: () => "http://ok.test/report.csv",
			path: async () => copy,
			saveAs: async (file: string) => writeFileSync(file, "a,b"),
		});
		await events.savesEnded();
		expect(events.kept()).toHaveLength(1);
		expect(existsSync(copy)).toBe(true);
		on = true;
		events.purgeDownloads();
		expect(existsSync(copy)).toBe(false);
		expect(leftFiles()).toEqual([]);
	});

	test.skipIf(process.getuid?.() === 0)("deletes the saved file and names the copy of the browser when only that copy stays", async () => {
		let on = false;
		const { existing, events, asPage } = setup(scratch.dir, () => on);
		const locked = path.join(scratch.dir, "locked");
		const copy = path.join(locked, "browser-copy");
		mkdirSync(locked);
		writeFileSync(copy, "a,b");
		existing.emit("download", {
			suggestedFilename: () => "report.csv",
			url: () => "http://ok.test/report.csv",
			path: async () => copy,
			saveAs: async (file: string) => writeFileSync(file, "a,b"),
		});
		await events.savesEnded();
		on = true;
		chmodSync(locked, 0o500);
		try {
			events.purgeDownloads();
			events.purgeDownloads();
			expect(leftFiles()).toEqual([]);
			expect(events.undeleted()).toEqual([copy]);
			expect(events.drainNotices(asPage(existing)).filter((notice) => notice.includes(copy))).toHaveLength(1);
		} finally {
			chmodSync(locked, 0o700);
		}
		events.purgeDownloads();
		expect(existsSync(copy)).toBe(false);
		expect(events.undeleted()).toEqual([]);
	});

	test.each([
		["the save fails", () => scratch.dir],
		["the output folder cannot be used", () => "/dev/null/out"],
	])("deletes the copy of the browser when %s, because no later check knows it", async (_name, folder) => {
		const { existing, events } = setup(folder());
		let deletes = 0;
		existing.emit("download", {
			suggestedFilename: () => "report.csv",
			url: () => "http://ok.test/report.csv",
			delete: async () => void deletes++,
			saveAs: async () => {
				throw new Error("disk full");
			},
		});
		await events.savesEnded();
		expect(deletes).toBe(1);
	});

	test("never reports a download that began while events were hidden, and reports one from before", async () => {
		const { existing, events, asPage } = setup(scratch.dir);
		const finish: (() => void)[] = [];
		const download = (name: string) => ({ suggestedFilename: () => name, url: () => `http://ok.test/${name}`, cancel: async () => undefined, saveAs: (file: string) => new Promise<void>((resolve) => finish.push(() => (writeFileSync(file, "x"), resolve()))) });
		existing.emit("download", download("before.csv"));
		const show = events.hideEvents(asPage(existing));
		existing.emit("download", download("during.csv"));
		show();
		existing.emit("download", download("after.csv"));

		for (const end of finish) end();
		await new Promise((resolve) => setTimeout(resolve, 5));

		expect(events.drainNotices(asPage(existing)).map((notice) => notice.split(" ")[2])).toEqual(["before.csv", "after.csv"]);
	});

	test("cancels a download from any address that began while events were hidden, and leaves no file and no notice", async () => {
		const { existing, events, asPage } = setup(scratch.dir);
		let cancels = 0;
		let deletes = 0;
		const show = events.hideEvents(asPage(existing));
		existing.emit("download", {
			suggestedFilename: () => "export.csv",
			url: () => "http://ok.test/export.csv",
			cancel: async () => void cancels++,
			delete: async () => void deletes++,
			saveAs: async (file: string) => writeFileSync(file, "PHI"),
		});
		show();
		await events.savesEnded();
		expect(cancels).toBe(1);
		expect(deletes).toBe(1);
		expect(leftFiles()).toEqual([]);
		expect(events.kept()).toEqual([]);
		expect(events.drainNotices(asPage(existing))).toEqual([]);
	});

	test("reports a failed download without throwing", async () => {
		const { existing, events, asPage } = setup();
		existing.emit("download", {
			suggestedFilename: () => "x.bin",
			url: () => "http://ok.test/x.bin",
			saveAs: async () => {
				throw new Error("disk full");
			},
		});
		await new Promise((resolve) => setTimeout(resolve, 5));
		expect(events.drainNotices(asPage(existing))).toEqual([
			"- Download of x.bin failed: disk full",
		]);
	});
});

describe("downloads from a listed address", () => {
	const listed = (url: string): boolean => url.startsWith("http://ehr.test");

	test("cancels a download whose final address is listed and saves nothing", async () => {
		const { existing, events, asPage } = setup(scratch.dir, listed);
		let canceled = false;
		let saved = false;
		existing.emit("download", {
			suggestedFilename: () => "chart.pdf",
			url: () => "http://ehr.test/chart.pdf",
			cancel: async () => void (canceled = true),
			saveAs: async () => void (saved = true),
		});
		await new Promise((resolve) => setTimeout(resolve, 5));
		expect(canceled).toBe(true);
		expect(saved).toBe(false);
		expect(events.drainNotices(asPage(existing))).toEqual([BLOCKED_DOWNLOAD_NOTICE]);
	});

	test("deletes a saved file when its address joins the list afterwards", async () => {
		let on = false;
		const { existing, events, asPage } = setup(scratch.dir, (url) => on && listed(url));
		let file = "";
		existing.emit("download", {
			suggestedFilename: () => "chart.pdf",
			url: () => "http://ehr.test/chart.pdf",
			cancel: async () => undefined,
			saveAs: async (target: string) => {
				file = path.join(scratch.dir, path.basename(target));
				writeFileSync(target, "PHI");
			},
		});
		await new Promise((resolve) => setTimeout(resolve, 5));
		expect(existsSync(file)).toBe(true);
		on = true;
		events.purgeDownloads();
		expect(existsSync(file)).toBe(false);
		expect(events.drainNotices(asPage(existing))).toEqual([BLOCKED_DOWNLOAD_NOTICE]);
	});
});

describe("a saved download whose address names no host", () => {
	const save = async (address: string, shown: string[]) => {
		const list = { on: false };
		const { existing, events } = setup(scratch.dir, (url) => list.on && new URL(url).hostname === "ehr.test");
		existing.shown = shown;
		existing.emit("download", {
			suggestedFilename: () => "chart.csv",
			url: () => address,
			cancel: async () => undefined,
			saveAs: async (target: string) => writeFileSync(target, "PHI"),
		});
		await events.savesEnded();
		existing.shown = ["https://ok.test/"];
		expect(events.kept()).toHaveLength(1);
		list.on = true;
		events.purgeDownloads();
		return events.kept().length;
	};

	test.each([
		["the page", "data:text/csv,PHI", ["https://ehr.test/chart"]],
		["a frame of the page", "data:text/csv,PHI", ["https://ok.test/", "https://ehr.test/chart"]],
		["the page, from a blob with no origin", "blob:null/1b2c", ["https://ehr.test/chart"]],
	])("is deleted when the site of %s joins the list", async (_name, address, shown) => {
		expect(await save(address, shown)).toBe(0);
	});

	test.each([
		["no page of the site was open", "data:text/csv,x", ["https://ok.test/"]],
	])("stays when %s", async (_name, address, shown) => {
		expect(await save(address, shown)).toBe(1);
	});
});

describe("a download from a named host that is not listed", () => {
	const FILE = "https://files.test/x.csv";
	const EHR = "https://ehr.test/chart";
	const OK = "https://ok.test/";
	const rig = (on: boolean) => {
		const list = { on };
		const made = setup(scratch.dir, (url) => list.on && URL.canParse(url) && new URL(url).hostname === "ehr.test");
		let cancels = 0;
		const request = (tab: FakeTab | undefined, url: string, from: object | null = null) => {
			const asked = {
				url: () => url,
				isNavigationRequest: () => true,
				redirectedFrom: () => from,
				frame: () => {
					if (!tab) throw new Error("Frame for this navigation request is not available");
					return { page: () => tab };
				},
			};
			made.context.emit("request", asked);
			return asked;
		};
		const download = (tab: FakeTab, url = FILE) =>
			void tab.emit("download", { suggestedFilename: () => "x.csv", url: () => url, cancel: async () => void cancels++, saveAs: async (target: string) => writeFileSync(target, "PHI") });
		const join = () => {
			list.on = true;
			made.events.purgeDownloads();
			return made.events.kept().length;
		};
		return { ...made, request, download, join, cancels: () => cancels };
	};

	test.each([
		["the page", [EHR]],
		["a frame of the page", [OK, EHR]],
	])("is canceled with the notice when %s is listed", async (_name, shown) => {
		const { existing, events, asPage, download, cancels } = rig(true);
		existing.shown = shown;
		download(existing);
		await events.savesEnded();
		expect(cancels()).toBe(1);
		expect(leftFiles()).toEqual([]);
		expect(events.drainNotices(asPage(existing))).toEqual([BLOCKED_DOWNLOAD_NOTICE]);
	});

	test.each([
		["the page", [EHR]],
		["a frame of the page", [OK, EHR]],
	])("is deleted with the notice when the site of %s joins the list later", async (_name, shown) => {
		const { existing, events, asPage, download, join } = rig(false);
		existing.shown = shown;
		download(existing);
		await events.savesEnded();
		existing.shown = [OK];
		events.drainNotices(asPage(existing));
		expect(join()).toBe(0);
		expect(leftFiles()).toEqual([]);
		expect(events.drainNotices(asPage(existing))).toEqual([BLOCKED_DOWNLOAD_NOTICE]);
	});

	test("counts as the page that asked for it, also when the tab moved before the file came", async () => {
		const { existing, events, request, download, join } = rig(false);
		existing.shown = [EHR];
		request(existing, FILE);
		existing.shown = [OK];
		download(existing);
		await events.savesEnded();
		expect(join()).toBe(0);
	});

	test("stays when a page with no listed site asked for it and the tab then moved to a listed one", async () => {
		const { existing, events, request, download, join } = rig(false);
		existing.shown = [OK];
		request(existing, FILE);
		existing.shown = [EHR];
		download(existing);
		await events.savesEnded();
		expect(join()).toBe(1);
	});

	test.each([
		["the first page is", EHR, "https://go.test/1"],
		["a redirect between them is", OK, "https://ehr.test/export"],
	])("is deleted when it came through redirects and %s listed later", async (_name, page, hop) => {
		const { existing, events, request, download, join } = rig(false);
		existing.shown = [page];
		const first = request(existing, hop);
		existing.shown = [OK];
		request(existing, FILE, first);
		download(existing);
		await events.savesEnded();
		expect(join()).toBe(0);
	});

	test.each([
		["one that reports to the page that opened it", false],
		["one that is a tab of its own", true],
	])("of a new blank window, %s, counts as the page that opened it", async (_name, own) => {
		const { context, existing, events, request, download, join } = rig(false);
		existing.shown = [EHR];
		const popup = new FakeTab();
		popup.shown = ["about:blank"];
		Object.assign(popup, { opener: async () => existing });
		request(undefined, FILE);
		if (own) context.emit("page", popup);
		download(own ? popup : existing);
		await events.savesEnded();
		existing.shown = [OK];
		expect(join()).toBe(0);
	});

	test("stays when a page of its own site started it, also when a listed page opened that window", async () => {
		const { context, existing, events, download, join } = rig(false);
		existing.shown = [EHR];
		const popup = new FakeTab();
		popup.shown = [OK];
		Object.assign(popup, { opener: async () => existing });
		await learnOpener(popup as unknown as Page);
		context.emit("page", popup);
		download(popup);
		await events.savesEnded();
		expect(join()).toBe(1);
	});

	test.each([
		["still wait for an answer", false],
		["ended", true],
	])("counts as the page that asked for it, also after 1,500 requests of other tabs that %s", async (_name, ended) => {
		const { context, existing, events, request, download, join } = rig(false);
		existing.shown = [EHR];
		request(existing, FILE);
		existing.shown = [OK];
		const other = new FakeTab();
		other.shown = [OK];
		for (let at = 0; at < 1_500; at++) {
			const asked = request(other, `https://ok.test/${at}`);
			if (ended) context.emit("requestfinished", asked);
		}
		download(existing);
		await events.savesEnded();
		expect(join()).toBe(0);
	});

	test("counts as the page that asked for it when its request ended before the download began", async () => {
		const { context, existing, events, request, download, join } = rig(false);
		existing.shown = [EHR];
		context.emit("requestfailed", request(existing, FILE));
		existing.shown = [OK];
		download(existing);
		await events.savesEnded();
		expect(join()).toBe(0);
	});

	test("stays when another tab with a listed page asked for the same file before", async () => {
		const { context, existing, events, request, download, join } = rig(false);
		const other = new FakeTab();
		context.emit("page", other);
		other.shown = [EHR];
		request(other, FILE);
		request(existing, FILE);
		download(other);
		download(existing);
		await events.savesEnded();
		expect(join()).toBe(1);
	});
});

const leftFiles = (): string[] => readdirSync(scratch.dir).filter((name) => /^(download-|\.pw-)/.test(name));

describe("a download that is being saved when its address joins the list", () => {
	const begin = (saveAs: (target: string, canceled: Promise<void>) => Promise<void>, hidden = false) => {
		const list = { on: false };
		const { existing, events, asPage } = setup(scratch.dir, () => list.on);
		const canceled = Promise.withResolvers<void>();
		let cancels = 0;
		const show = hidden ? events.hideEvents(asPage(existing)) : undefined;
		existing.emit("download", {
			suggestedFilename: () => "chart.pdf",
			url: () => "http://ehr.test/chart.pdf",
			cancel: async () => {
				cancels++;
				canceled.resolve();
			},
			saveAs: (target: string) => saveAs(target, canceled.promise),
		});
		show?.();
		return { events, list, tab: asPage(existing), cancels: () => cancels };
	};

	test("is canceled at once", async () => {
		const { events, list, tab, cancels } = begin(async (_target, canceled) => {
			await canceled;
			throw new Error("canceled");
		});
		list.on = true;
		events.purgeDownloads();
		expect(cancels()).toBe(1);
		list.on = false;
		await events.savesEnded();
		expect(events.drainNotices(tab)).toEqual([BLOCKED_DOWNLOAD_NOTICE]);
	});

	test("gives no notice when it began while events were hidden, and still leaves no file", async () => {
		const { events, list, tab } = begin(async (target, canceled) => {
			await canceled;
			writeFileSync(target, "PHI");
		}, true);
		list.on = true;
		events.purgeDownloads();
		await events.savesEnded();
		expect(leftFiles()).toEqual([]);
		expect(events.drainNotices(tab)).toEqual([]);
	});

	test("loses the part that is on the disk at once, also when the save never ends", async () => {
		const { events, list } = begin(async (target) => {
			writeFileSync(target, "PH");
			await new Promise(() => undefined);
		});
		list.on = true;
		events.purgeDownloads();
		events.purgeDownloads();
		expect(leftFiles()).toEqual([]);
		expect(deleteLeftovers()).toEqual([]);
	});

	test("lets pw name the part that it cannot delete", async () => {
		let part = "";
		const { events, list } = begin(async (target) => {
			part = target;
			writeFileSync(target, "PH");
			await new Promise(() => undefined);
		});
		list.on = true;
		chmodSync(scratch.dir, 0o500);
		chmodSync(path.dirname(part), 0o500);
		try {
			events.purgeDownloads();
			expect(deleteLeftovers()).toEqual([part]);
		} finally {
			chmodSync(scratch.dir, 0o700);
			chmodSync(path.dirname(part), 0o700);
		}
		expect(deleteLeftovers()).toEqual([]);
		expect(leftFiles()).toEqual([]);
	});

	test("does not touch a file of the person that has the name of the download", async () => {
		let part = "";
		const { events, list } = begin(async (target, canceled) => {
			part = target;
			writeFileSync(target, "PH");
			await canceled;
		});
		const own = path.join(scratch.dir, path.basename(part));
		writeFileSync(own, "my own notes");
		list.on = true;
		events.purgeDownloads();
		await events.savesEnded();
		expect(readFileSync(own, "utf8")).toBe("my own notes");
		expect(leftFiles()).toEqual([path.basename(own)]);
	});

	test("leaves no file when it still ends after its address left the list again", async () => {
		const { events, list, tab } = begin(async (target, canceled) => {
			await canceled;
			writeFileSync(target, "PHI");
		});
		list.on = true;
		events.purgeDownloads();
		list.on = false;
		await events.savesEnded();
		expect(leftFiles()).toEqual([]);
		expect(events.drainNotices(tab)).toEqual([BLOCKED_DOWNLOAD_NOTICE]);
	});

	test("leaves no part of a file when the save failed", async () => {
		const { events } = begin(async (target) => {
			writeFileSync(target, "PH");
			throw new Error("disk full");
		});
		await events.savesEnded();
		expect(leftFiles()).toEqual([]);
	});
});

const saveChartOf = async () => {
	let on = false;
	const { existing, events, asPage } = setup(scratch.dir, () => on);
	let file = "";
	existing.emit("download", {
		suggestedFilename: () => "chart.pdf",
		url: () => "http://ehr.test/chart.pdf",
		cancel: async () => undefined,
		saveAs: async (target: string) => {
			file = path.join(scratch.dir, path.basename(target));
			writeFileSync(target, "PHI");
		},
	});
	await new Promise((resolve) => setTimeout(resolve, 5));
	return { events, file, tab: asPage(existing), list: (state: boolean) => void (on = state) };
};

describe("a download that changed after it was saved, when its address joins the list", () => {
	test.each(["my own notes", "own"])("stays without any access and is named until it is gone (%s)", async (text) => {
		const { events, file, tab, list } = await saveChartOf();
		writeFileSync(file, text);
		list(true);
		events.purgeDownloads();
		events.purgeDownloads();
		expect(statSync(file).mode & 0o777).toBe(0);
		expect(events.undeleted()).toEqual([file]);
		const notices = events.drainNotices(tab);
		expect(notices).toHaveLength(1);
		expect(notices[0]).toMatch(/changed after it was saved/);
		expect(notices[0]).toContain(file);
		chmodSync(file, 0o600);
		expect(readFileSync(file, "utf8")).toBe(text);
		list(false);
		events.purgeDownloads();
		expect(statSync(file).mode & 0o777).toBe(0);
		rmSync(file);
		events.purgeDownloads();
		expect(events.undeleted()).toEqual([]);
	});
});

describe("a changed download on Windows", () => {
	test("is kept and named as still readable, because mode 000 has no effect there", async () => {
		const platform = Object.getOwnPropertyDescriptor(process, "platform") as PropertyDescriptor;
		const { events, file, tab, list } = await saveChartOf();
		writeFileSync(file, "my own notes");
		list(true);
		Object.defineProperty(process, "platform", { value: "win32" });
		try {
			events.purgeDownloads();
		} finally {
			Object.defineProperty(process, "platform", platform);
		}
		expect(statSync(file).mode & 0o777).toBe(0o600);
		expect(events.undeleted()).toEqual([file]);
		const notices = events.drainNotices(tab);
		expect(notices).toHaveLength(1);
		expect(notices[0]).toMatch(/still readable/);
		expect(notices[0]).toContain(file);
		expect(notices[0]).not.toContain("my own notes");
		expect(readFileSync(file, "utf8")).toBe("my own notes");
	});
});

describe("a request to a listed address", () => {
	test("is not in the request log, and an older one leaves it when its address joins the list", () => {
		const context = new EventEmitter() as EventEmitter & { pages(): Page[] };
		const tab = new FakeTab();
		context.pages = () => [tab as unknown as Page];
		let hosts = ["ehr.test"];
		const events = attach(context as unknown as BrowserContext, scratch.dir, (url) => hosts.includes(new URL(url).hostname));
		const send = (url: string) => tab.emit("request", { url: () => url, isNavigationRequest: () => false, serviceWorker: () => null, frame: () => tab.main });
		const seen = () => events.requests(tab as unknown as Page).map((request) => request.url());
		send("https://ehr.test/chart?name=jane");
		send("https://late.test/a");
		send("https://ok.test/b");
		expect(seen()).toEqual(["https://late.test/a", "https://ok.test/b"]);
		hosts = [];
		expect(seen()).toEqual(["https://late.test/a", "https://ok.test/b"]);
		hosts = ["late.test"];
		expect(seen()).toEqual(["https://ok.test/b"]);
	});
});

describe("the request log of a page whose address names a listed host", () => {
	test.each([
		["an address that names it", "https://ok.test/login?back=https://ehr.test/", []],
		["a listed frame", "https://ok.test/next", ["https://ehr.test/chart"]],
	])("holds no request of the page before it, with %s", (_name, next, frames) => {
		const { existing, events, asPage } = setup(scratch.dir, (url) => url.startsWith("https://ehr.test"));
		const send = (url: string, navigates: boolean) => existing.emit("request", { url: () => url, isNavigationRequest: () => navigates, serviceWorker: () => null, frame: () => existing.main });
		send("https://ok.test/", true);
		send("https://ok.test/a", false);
		expect(events.requests(asPage(existing))).toHaveLength(2);
		existing.shown = ["https://ok.test/", ...frames];
		send(next, true);
		expect(events.requests(asPage(existing))).toEqual([]);
	});
});

describe("a page of the browser itself while the list is not empty", () => {
	test.each(["chrome://newtab/", "https://ntp.msn.com/edge/ntp", "chrome://history/"])("%s records no console line and no request, also after the person left it", (address) => {
		const { existing, events, asPage } = setup(scratch.dir);
		const send = (url: string) => existing.emit("request", { url: () => url, isNavigationRequest: () => false, serviceWorker: () => null, frame: () => existing.main });
		existing.shown = [address];
		existing.log("log", "tile: Jane Chart");
		existing.emit("pageerror", new Error("Jane Chart"));
		send("https://tiles.test/jane");
		existing.shown = ["https://ok.test/"];
		existing.log("log", "tile: Jane Chart", "chrome://resources/tiles.js");
		existing.log("log", "ok line");
		expect(events.drain(asPage(existing))).toEqual([{ type: "log", text: "ok line" }]);
		expect(events.requests(asPage(existing))).toEqual([]);
	});

	test("a blank popup of a listed page records nothing", async () => {
		const { existing, events, asPage } = setup(scratch.dir, (url) => url.startsWith("https://ehr.test"));
		const opener = new FakeTab();
		opener.shown = ["https://ehr.test/chart"];
		existing.shown = ["about:blank"];
		Object.assign(existing, { opener: async () => asPage(opener) });
		await learnOpener(asPage(existing));
		existing.log("log", "Jane Chart");
		expect(events.drain(asPage(existing))).toEqual([]);
	});
});

describe("a session whose list is empty", () => {
	test("searches no text of a page for a host", () => {
		const context = new EventEmitter() as EventEmitter & { pages(): Page[] };
		const tab = new FakeTab();
		tab.shown = ["https://ok.test/"];
		context.pages = () => [tab as unknown as Page];
		let checks = 0;
		let empty = true;
		const events = attach(context as unknown as BrowserContext, scratch.dir, () => (checks++, false), () => empty);
		tab.log("log", "see https://ok.test/");
		tab.emit("request", { url: () => "https://ok.test/a", isNavigationRequest: () => false, serviceWorker: () => null, frame: () => tab.main });
		expect(events.console(tab as unknown as Page)).toHaveLength(1);
		expect(events.requests(tab as unknown as Page)).toHaveLength(1);
		expect(checks).toBe(0);
		empty = false;
		events.console(tab as unknown as Page);
		expect(checks).toBeGreaterThan(0);
	});
});

describe("a dialog or a download of an unlisted page that names a listed host", () => {
	test("shows no text of it", async () => {
		const { existing, events, asPage } = setup(scratch.dir, (url) => url.startsWith("https://ehr.test"));
		existing.emit("dialog", { type: () => "alert", message: () => `${"x".repeat(190)} https://ehr.test/chart?name=jane` });
		existing.emit("download", { suggestedFilename: () => "jane ehr.test", url: () => "https://ok.test/a", saveAs: async (file: string) => writeFileSync(file, "x") });
		await events.savesEnded();
		expect(events.modal(asPage(existing)).join()).toContain(PHI_HIDDEN);
		expect([...events.modal(asPage(existing)), ...events.drainNotices(asPage(existing))].join()).not.toMatch(/jane|xxx/);
	});
});

describe("a tab that shows a listed frame", () => {
	const listed = (url: string): boolean => url.startsWith("https://ehr.test");
	const send = (tab: FakeTab) => tab.emit("request", { url: () => "https://cdn.test/a?name=jane", isNavigationRequest: () => false, serviceWorker: () => null, frame: () => tab.main });

	test("records no console line, page error or request", () => {
		const { existing, events, asPage } = setup(scratch.dir, listed);
		existing.shown = ["https://ok.test/", "https://ehr.test/chart"];
		existing.log("error", "jane");
		existing.emit("pageerror", new Error("jane"));
		send(existing);
		expect(events.console(asPage(existing))).toEqual([]);
		expect(events.drain(asPage(existing))).toEqual([]);
		expect(events.totals(asPage(existing))).toEqual({ errors: 0, warnings: 0 });
		existing.shown = ["https://ok.test/"];
		expect(events.requests(asPage(existing))).toEqual([]);
	});

	test("records no line that a listed document sends after its frame is gone", () => {
		const { existing, events, asPage } = setup(scratch.dir, listed);
		existing.shown = ["https://ok.test/", "about:blank"];
		existing.log("log", "jane", "https://ehr.test/chart");
		const thrown = new Error("jane");
		thrown.stack = "Error: jane\n    at https://ehr.test/chart:1:1";
		existing.emit("pageerror", thrown);
		existing.log("log", "kept", "https://ok.test/");
		expect(events.console(asPage(existing))).toEqual([{ type: "log", text: "kept" }]);
	});
});

describe("an announcement", () => {
	test("belongs to no tab, is kept once and goes when it was shown", () => {
		const { events, existing, asPage } = setup();
		events.announce("- [A]");
		events.announce("- [A]");
		expect(events.drainNotices(asPage(existing))).toEqual([]);
		expect(events.drainAnnouncements()).toEqual(["- [A]"]);
		expect(events.drainAnnouncements()).toEqual([]);
	});
});

describe("a console line that names a listed address", () => {
	test("is hidden in full when it comes, and an older line when its address joins the list", () => {
		let hosts = ["https://ehr.test"];
		const { existing, events, asPage } = setup(scratch.dir, (url) => phiOrigin(url, hosts) !== undefined);
		existing.log("error", "WebSocket connection to 'wss://ehr.test/live?name=jane' failed");
		existing.log("error", "Access to fetch at 'https://late.test/a?name=joan' was blocked");
		existing.log("error", "see https://ok.test/help");
		hosts = ["https://late.test"];
		for (const entries of [events.console(asPage(existing)), events.drain(asPage(existing))])
			expect(entries.map((entry) => entry.text)).toEqual([`(${PHI_HIDDEN})`, `(${PHI_HIDDEN})`, "see https://ok.test/help"]);
	});

	test.each([
		"https://ehr.test/patients/O'Connor/123",
		'https://ehr.test/find?name="Jane Doe"',
		"https://ehr.test/find?name=<jane>`doe`",
		"https://ehr.test/a\npatient jane",
		"ehr.test/chart/jane",
		"https:\\u002F\\u002Fehr.test\\u002Fjane",
		"https:\\x2f\\x2fehr.test\\x2fjane",
	])("shows no part of %j", (text) => {
		const { existing, events, asPage } = setup(scratch.dir, (url) => phiOrigin(url, ["https://ehr.test"]) !== undefined);
		existing.log("log", `open ${text} now`);
		expect(events.console(asPage(existing))[0]?.text).toBe(`(${PHI_HIDDEN})`);
	});
});

describe("a listed address inside another address of a console line", () => {
	test.each([
		"https://ok.test/go?next=https://ehr.test/chart/jane",
		"https://ok.test/go?next=https%3A%2F%2Fehr.test%2Fchart%2Fjane",
		"https://ok.test/go?next=https%253A%252F%252Fehr.test%252Fchart%252Fjane",
		"https://ok.test/go?next=//ehr.test/chart/jane",
		"//ehr.test/chart/jane",
		"https://ok.test/go?a=https://other.test/&next=wss://app.ehr.test/chart/jane",
		"https://ok.test/?next=https%3A%2F%2Fehr.test&patient=jane",
		"https://ok.test/?next=https%3A%2F%2Fehr.test%26patient%3Djane",
		"https://ok.test/?next=https://ehr.test;patient=jane",
		"https://ok.test/?next=https://ehr.test:8443,jane",
		"https://ok.test/?next=https://user:word@ehr.test&patient=jane",
		"https://ok.test/?site=ehr.test&patient=jane",
		"https://ok.test/?mail=jane@app.ehr.test",
		"https://ok.test/proxy/ehr.test/chart/jane",
		"https://ok.test/?next=https%2525253A%2525252F%2525252Fehr.test&patient=jane",
		"https:\\/\\/ehr.test\\/chart\\/jane",
	])("hides %s", (address) => {
		const { existing, events, asPage } = setup(scratch.dir, (url) => phiOrigin(url, ["https://ehr.test"]) !== undefined);
		existing.log("error", `Blocked ${address} here`);
		expect(events.console(asPage(existing))[0]?.text).toBe(`(${PHI_HIDDEN})`);
	});

	test("hides a listed name without a dot and a listed IPv6 address before another parameter", () => {
		const { existing, events, asPage } = setup(scratch.dir, (url) => phiOrigin(url, ["https://charts", "https://[::2]"]) !== undefined);
		const lines = ["https://ok.test/?next=https%3A%2F%2Fcharts&patient=jane", "https://ok.test/?next=https://user:word@charts,jane", "open https://charts jane", "https://ok.test/?next=https://[::2]&patient=joan"];
		for (const line of [...lines, "https://ok.test/charts/today"]) existing.log("error", line);
		expect(events.console(asPage(existing)).map((entry) => entry.text)).toEqual([...lines.map(() => `(${PHI_HIDDEN})`), "https://ok.test/charts/today"]);
	});

	test("reads a long line with many words in a short time", () => {
		const { existing, events, asPage } = setup(scratch.dir, (url) => phiOrigin(url, ["https://ehr.test"]) !== undefined);
		const words = "test-".repeat(100_000);
		const start = performance.now();
		existing.log("log", `${words} https://ehr.test/jane`);
		expect(events.console(asPage(existing))[0]?.text).toBe(`(${PHI_HIDDEN})`);
		expect(performance.now() - start).toBeLessThan(2_000);
	});

	test("keeps a request with such an address out of the request log", () => {
		let hosts = ["https://ehr.test"];
		const { existing, events, asPage } = setup(scratch.dir, (url) => phiOrigin(url, hosts) !== undefined);
		const send = (url: string) => existing.emit("request", { url: () => url, isNavigationRequest: () => false, serviceWorker: () => null, frame: () => existing.main });
		send("https://ok.test/go?next=https%3A%2F%2Fehr.test%2Fchart%2Fjane");
		send("https://ok.test/go?next=https%3A%2F%2Flate.test%2Fchart");
		send("https://ok.test/next");
		expect(events.requests(asPage(existing))).toHaveLength(2);
		hosts = ["https://late.test"];
		expect(events.requests(asPage(existing)).map((request) => request.url())).toEqual(["https://ok.test/next"]);
	});

	test("shows an address whose inner addresses are not listed, also a malformed one", () => {
		const { existing, events, asPage } = setup(scratch.dir, (url) => phiOrigin(url, ["https://ehr.test"]) !== undefined);
		const text = "https://ok.test/go?next=https%3A%2F%2Fother.test%2F%zz//";
		existing.log("error", text);
		expect(events.console(asPage(existing))[0]?.text).toBe(text);
	});
});

describe("a saved download of a tab that closed", () => {
	const saves = async (context: EventEmitter, count: number): Promise<WeakRef<FakeTab>[]> => {
		const tabs: WeakRef<FakeTab>[] = [];
		for (let index = 0; index < count; index++) {
			const tab = new FakeTab();
			context.emit("page", tab);
			tab.emit("download", {
				suggestedFilename: () => `${index}.pdf`,
				url: () => "http://ehr.test/chart.pdf",
				saveAs: async (target: string) => writeFileSync(target, "PHI"),
			});
			tabs.push(new WeakRef(tab));
		}
		await new Promise((resolve) => setTimeout(resolve, 20));
		return tabs;
	};

	test("is still deleted when its address joins the list, and an open tab says so", async () => {
		let on = false;
		const { context, existing, events, asPage } = setup(scratch.dir, () => on);
		await saves(context, 1);
		on = true;
		events.purgeDownloads();
		expect(readdirSync(scratch.dir)).toEqual([]);
		expect(events.drainNotices(asPage(existing))).toEqual([BLOCKED_DOWNLOAD_NOTICE]);
	});

	test("does not keep the tab in memory", async () => {
		const { context, events } = setup(scratch.dir);
		const tabs = await saves(context, 40);
		for (let round = 0; round < 5; round++) {
			Bun.gc(true);
			await new Promise((resolve) => setTimeout(resolve, 5));
		}
		expect(tabs.filter((tab) => tab.deref()).length).toBeLessThan(20);
		events.purgeDownloads();
	});
});

describe("a download of a listed address that cannot be deleted", () => {
	const chart = (over: object = {}) => ({
		suggestedFilename: () => "jane-doe.pdf",
		url: () => "http://ehr.test/chart.pdf",
		cancel: async () => undefined,
		saveAs: async (target: string) => writeFileSync(target, "PHI"),
		...over,
	});
	const downloads = (): string[] => readdirSync(scratch.dir).filter((name) => name.startsWith("download-"));

	test("is tried again at the next check, and does not stop the deletion of another one", async () => {
		let on = false;
		const { existing, events, asPage } = setup(scratch.dir, () => on);
		existing.emit("download", chart());
		existing.emit("download", chart());
		await new Promise((resolve) => setTimeout(resolve, 5));
		expect(downloads()).toHaveLength(2);
		on = true;
		chmodSync(scratch.dir, 0o500);
		try {
			expect(() => events.purgeDownloads()).not.toThrow();
			events.purgeDownloads();
		} finally {
			chmodSync(scratch.dir, 0o700);
		}
		const notices = events.drainNotices(asPage(existing));
		expect(notices).toHaveLength(2);
		for (const notice of notices) expect(notice).toContain("could not be deleted");
		expect(events.undeleted().map((file) => path.basename(file)).sort()).toEqual(downloads().sort());
		expect(notices.join()).not.toContain("jane-doe");
		events.purgeDownloads();
		expect(events.undeleted()).toEqual([]);
		expect(downloads()).toEqual([]);
	});

	test("is tried again and stays named after its address left the list", async () => {
		let on = false;
		const { existing, events } = setup(scratch.dir, () => on);
		existing.emit("download", chart());
		await new Promise((resolve) => setTimeout(resolve, 5));
		on = true;
		chmodSync(scratch.dir, 0o500);
		try {
			events.purgeDownloads();
			on = false;
			events.purgeDownloads();
			expect(events.undeleted()).toHaveLength(1);
		} finally {
			chmodSync(scratch.dir, 0o700);
		}
		events.purgeDownloads();
		expect(events.undeleted()).toEqual([]);
		expect(downloads()).toEqual([]);
	});

	test("is tried again when its address joined the list while it was saved", async () => {
		let on = false;
		const { existing, events, asPage } = setup(scratch.dir, () => on);
		existing.emit("download", chart({
			saveAs: async (target: string) => {
				writeFileSync(target, "PHI");
				on = true;
				chmodSync(scratch.dir, 0o500);
			},
		}));
		await new Promise((resolve) => setTimeout(resolve, 5));
		chmodSync(scratch.dir, 0o700);
		expect(downloads()).toEqual([]);
		expect(events.drainNotices(asPage(existing)).join()).not.toContain("jane-doe");
		expect(deleteLeftovers()).toEqual([]);
		expect(leftFiles()).toEqual([]);
	});

	test("does not name the file when the save fails", async () => {
		let on = false;
		const { existing, events, asPage } = setup(scratch.dir, () => on);
		existing.emit("download", chart({
			saveAs: async () => {
				on = true;
				throw new Error("jane-doe.pdf is gone");
			},
		}));
		await new Promise((resolve) => setTimeout(resolve, 5));
		expect(events.drainNotices(asPage(existing))).toEqual([BLOCKED_DOWNLOAD_NOTICE]);
	});
});

describe("the copy of the browser of a download that pw does not keep", () => {
	test.each([
		["is refused at once", true],
		["is canceled while it is saved", false],
	])("is named and tried again when it cannot be deleted and the download %s", async (_name, first) => {
		const list = { on: first };
		const { existing, events } = setup(scratch.dir, () => list.on);
		const folder = path.join(scratch.dir, "browser");
		mkdirSync(folder);
		const copy = path.join(folder, "guid");
		writeFileSync(copy, "PHI");
		let end = (): void => undefined;
		existing.emit("download", {
			suggestedFilename: () => "x.csv",
			url: () => "https://ehr.test/x.csv",
			cancel: async () => end(),
			delete: async () => undefined,
			path: async () => copy,
			saveAs: () => new Promise<void>((_resolve, reject) => (end = () => reject(new Error("canceled")))),
		});
		chmodSync(folder, 0o500);
		try {
			list.on = true;
			events.purgeDownloads();
			await events.savesEnded();
			expect(events.undeleted()).toEqual([copy]);
			events.purgeDownloads();
			expect(events.undeleted()).toEqual([copy]);
		} finally {
			chmodSync(folder, 0o700);
		}
		events.purgeDownloads();
		expect(events.undeleted()).toEqual([]);
		expect(existsSync(copy)).toBe(false);
	});
});

describe("a saved download whose path holds another file later", () => {
	test("keeps the other file when the download address joins the list", async () => {
		let on = false;
		const { existing, events } = setup(scratch.dir, () => on);
		let file = "";
		existing.emit("download", {
			suggestedFilename: () => "chart.pdf",
			url: () => "http://ehr.test/chart.pdf",
			cancel: async () => undefined,
			saveAs: async (target: string) => {
				file = path.join(scratch.dir, path.basename(target));
				writeFileSync(target, "PHI");
			},
		});
		await new Promise((resolve) => setTimeout(resolve, 5));
		renameSync(file, `${file}.moved`);
		writeFileSync(file, "OTHER");
		on = true;
		events.purgeDownloads();
		expect(readFileSync(file, "utf8")).toBe("OTHER");
	});
});

describe("safeExtension", () => {
	test("keeps a plain extension and falls back to bin for anything else", () => {
		expect(safeExtension("report.csv")).toBe("csv");
		expect(safeExtension("noext")).toBe("bin");
		expect(safeExtension("x.a/b")).toBe("bin");
		expect(safeExtension("x.toolongextension")).toBe("bin");
		expect(safeExtension("x.")).toBe("bin");
	});
});
