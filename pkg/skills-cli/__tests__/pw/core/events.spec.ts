import { describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { existsSync, statSync, writeFileSync } from "node:fs";
import type { BrowserContext, Page } from "playwright-core";
import {
	attach,
	BLOCKED_DOWNLOAD_NOTICE,
	levelOf,
	meetsLevel,
	safeExtension,
} from "../../../src/pw/core/events";
import { savedMark, savedSince } from "../../../src/pw/core/files";
import { useTempScratch } from "../../../src/pw/test-support";

class FakeTab extends EventEmitter {
	address = "https://a.test/";
	readonly main = { url: () => this.address };

	mainFrame() {
		return this.main;
	}

	readonly request = (navigation: boolean, id: string) =>
		this.emit("request", {
			id,
			isNavigationRequest: () => navigation,
			serviceWorker: () => null,
			frame: () => this.main,
		});

	answer(status: number, frame: unknown = this.main): void {
		this.emit("response", { status: () => status, request: () => ({ isNavigationRequest: () => true, frame: () => frame }) });
	}

	log(type: string, text: string): void {
		this.emit("console", { type: () => type, text: () => text });
	}
}

const scratch = useTempScratch();

function setup(outputDir = "/tmp") {
	const context = new EventEmitter() as EventEmitter & { pages(): Page[] };
	const existing = new FakeTab();
	context.pages = () => [existing as unknown as Page];
	const events = attach(context as unknown as BrowserContext, outputDir);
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
		const mark = savedMark();
		const saved: string[] = [];
		existing.emit("download", {
			suggestedFilename: () => "report.csv",
			url: () => "http://ok.test/report.csv",
			saveAs: async (file: string) => {
				saved.push(file);
				writeFileSync(file, "a,b");
			},
		});
		await new Promise((resolve) => setTimeout(resolve, 5));
		expect(saved[0]).toStartWith(`${scratch.dir}/download-`);
		expect(savedSince(mark)).toEqual(saved);
		expect(statSync(saved[0] as string).mode & 0o777).toBe(0o600);
		expect(events.drainNotices(asPage(existing))).toEqual([
			`- Downloaded report.csv to ${saved[0]}`,
		]);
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
		const { existing, events, asPage } = setup(scratch.dir);
		events.guardDownloads(listed);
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
		const { existing, events, asPage } = setup(scratch.dir);
		let on = false;
		events.guardDownloads((url) => on && listed(url));
		let file = "";
		existing.emit("download", {
			suggestedFilename: () => "chart.pdf",
			url: () => "http://ehr.test/chart.pdf",
			cancel: async () => undefined,
			saveAs: async (target: string) => {
				file = target;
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

describe("safeExtension", () => {
	test("keeps a plain extension and falls back to bin for anything else", () => {
		expect(safeExtension("report.csv")).toBe("csv");
		expect(safeExtension("noext")).toBe("bin");
		expect(safeExtension("x.a/b")).toBe("bin");
		expect(safeExtension("x.toolongextension")).toBe("bin");
		expect(safeExtension("x.")).toBe("bin");
	});
});
