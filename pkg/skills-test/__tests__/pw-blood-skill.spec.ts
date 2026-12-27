import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { readRepoFile, REPO_ROOT } from "./test-support";

const SKILL = readRepoFile("plugins", "dg", "skills", "pw", "SKILL.md");
const REFERENCE = readRepoFile("plugins", "dg", "skills", "pw", "references", "blood-browser.md");

const PICK = "dg picks Blood Browser by itself only for a headless --scratch open. Pass --browser=blood only when the human asks for Blood Browser.";
const SCRATCH = "For a page that needs no sign-in, open with dg pw open --scratch --headless: the session keeps no login.";
const INSTALL = "The human installs Blood Browser. An agent does not run its installer, and dg does not download it.";
const SIGN_IN = "When the open line says - Browser: blood, do not sign in to a site: dg cannot stop a typed password. For a site that needs a sign-in, open with --browser=chromium.";
const SECOND_REQUEST = "A switch loads the address again with GET, so an address whose GET changes data on the server gets two requests.";
const TLS = [
	"dg tested the certificate checks of Blood Browser 0.1.1 (linux-x64) on loopback only, on 2026-12-26: a good certificate loaded, and a wrong host name, an expired certificate, a self-signed certificate and an unknown authority were refused, for a page, a fetch and a frame.",
	"Not tested: intermediate certificate chains, revoked certificates, a certificate for a DNS name, a real site, and each other version or build of Blood Browser.",
	"Blood Browser 0.1.1 reads its trusted authorities from /etc/ssl/certs/ca-certificates.crt only and ignores SSL_CERT_FILE. On a system without that file (another Linux, macOS), it has no trusted authority, so an HTTPS load fails there with a certificate error, and dg then loads the page one time in Chromium while the session is clean. Turn Blood Browser off on such a system. An HTTPS load on such a system was not tested.",
];
const ATTACH =
	"pw attach is not changed: dg treats a Blood Browser server that a person starts as each other attached browser. dg refuses the attach while [pw] phi_sites is not empty. With an empty list, pw state-load works in that browser, because dg did not start it.";
const FRONT_MATTER = `---
name: pw
description: 'Drive a browser with pw: open sites, click, fill forms, snapshot, screenshot, scrape, mock requests, record video, save logins as named states.'
---
`;
const ADDRESS = "https://bloodbrowser.context.dev/";

const NOT_FOUND = [
	"Blood Browser not found. Tried:",
	"  DG_BLOOD_BROWSER (unset)",
	"  blood-browser on PATH",
	"  <home>/.local/bin/blood-browser",
	`dg does not download Blood Browser. Next: ask the person to install it from ${ADDRESS} , or set DG_BLOOD_BROWSER to the path of the blood-browser program.`,
];

const FIXED_TEXTS = [
	...NOT_FOUND,
	"DG_BLOOD_BROWSER is set to <path>, but no file is there. Next: correct the path or unset DG_BLOOD_BROWSER.",
	"<path> is not Blood Browser: the first line of its --version output is not 'blood-browser <version>'. Next: set DG_BLOOD_BROWSER to the blood-browser program, or remove the other program from PATH.",
	"Blood Browser has no Windows build. Next: use --browser=chrome, chromium or msedge, or run dg in WSL.",
	"--browser=blood does not take --profile: dg puts no profile into Blood Browser.",
	"--browser=blood does not take --from: dg puts no saved login into Blood Browser.",
	"--browser=blood does not take --wsl-headed: Blood Browser has no window.",
	"Blood Browser has no window: this session runs headless.",
	"pw state-load is refused in a Blood Browser session: dg puts no saved login into Blood Browser.",
	"Blood Browser does not start while [pw] phi_sites is not empty: dg cannot keep it off the listed sites. Next: use Chromium, Chrome or Edge.",
	"pw runs nothing in this Blood Browser session while [pw] phi_sites is not empty: dg cannot keep it off the listed sites. Next: run pw close, then use Chromium, Chrome or Edge.",
	"- Browser: blood",
	"- Browser: chromium. Blood Browser did not start (<detail>), so dg opened this session in Chromium.",
	"- Browser: chromium. dg left Blood Browser (<reason>) and ran pw <verb> one time in Chromium<address part>. Element refs from before are stale.",
	", after it loaded the last address again",
	"dg stayed in Blood Browser (<reason>): pw <dirty verb> already ran in this session, and a switch to Chromium would lose its effect or repeat an action. dg did not run pw <verb> again. Next: run pw close, open with --scratch --headless --browser=chromium, and check what the earlier steps changed before you do one again.",
	"dg stayed in Blood Browser (<reason>): a page answered 429 in this session, so dg does not switch it to Chromium. dg did not run pw <verb> again. Next: give the site time, then start fresh with pw open.",
	"dg left Blood Browser (<reason>) and did not run pw <verb> <ref>: a ref from Blood Browser can name another element in Chromium. Next: take a new ref from the snapshot of this page and run pw <verb> again.",
	"dg left Blood Browser (<reason>) and loaded the last address again in Chromium, but that page opened another tab or closed, so dg did not run pw <verb>. Next: run pw tab-list and pw tab-select, then run pw <verb> again.",
	"dg left Blood Browser (<reason>) and loaded the last address again in Chromium, but a dialog is open there, so dg did not run pw <verb>. Next: run pw dialog-accept or pw dialog-dismiss, then run pw <verb> again.",
	"dg stayed in Blood Browser (<reason>): it found no Chromium-family browser. Next: ask the person before you run dg pw install-browser.",
	"dg left Blood Browser (<reason>), but Chromium did not start. No session is open.",
	"The list in [pw] phi_sites changed or could not be read while dg moved this session from Blood Browser to Chromium, so dg ended the session. Next: open a new session with pw open.",
	"dg: <variable> points at Blood Browser. dg starts Blood Browser by itself for a headless --scratch open, or with dg pw open --browser=blood. Next: unset <variable>.",
];

describe("the pw skill and Blood Browser", () => {
	test("SKILL.md names --browser=blood, holds the pick sentence and points to references/blood-browser.md", () => {
		expect(SKILL).toContain("--browser=blood");
		expect(SKILL).toContain(PICK);
		expect(SKILL).toContain("references/blood-browser.md");
	});

	test("SKILL.md holds the scratch sentence directly before the pick sentence", () => {
		expect(SKILL).toContain(SCRATCH);
		expect(SKILL.indexOf(SCRATCH)).toBeLessThan(SKILL.indexOf(PICK));
		expect(SKILL.slice(SKILL.indexOf(SCRATCH) + SCRATCH.length)).toMatch(/^\s*dg picks Blood Browser/);
	});

	test("SKILL.md lists blood in the --browser flag and has a References row", () => {
		expect(SKILL).toMatch(/`--browser=<b>` picks[^\n]*`blood`/);
		expect(SKILL).toMatch(/\|[^|\n]*Blood Browser[^|\n]*\|\s*`references\/blood-browser\.md`\s*\|/);
	});

	test("SKILL.md keeps its front matter", () => {
		expect(SKILL.startsWith(FRONT_MATTER)).toBe(true);
	});

	test("blood-browser.md holds each fixed sentence and the address unchanged", () => {
		for (const text of [PICK, INSTALL, SIGN_IN, SECOND_REQUEST, ...TLS, ATTACH, ADDRESS]) expect(REFERENCE).toContain(text);
	});

	test("blood-browser.md holds each fixed text of the build", () => {
		for (const text of FIXED_TEXTS) expect(REFERENCE).toContain(text);
	});

	test("blood-browser.md holds the limits and the parts that the plan names", () => {
		for (const part of [
			"pre-alpha",
			"not audited",
			"linux-x64",
			"no window",
			"fonts, form controls and page width",
			"is not noticed",
			"the temporary directory",
			"dg config set pw.blood false",
			"DG_PW_BLOOD=0",
			"--browser=chromium",
			"`--browser=blood`",
		])
			expect(REFERENCE).toContain(part);
	});

	test("no doc tells an agent to install Blood Browser or says that it gets a login or a profile", () => {
		for (const text of [SKILL, REFERENCE]) {
			expect(text).not.toMatch(/(run|use) (the )?(blood-browser )?install\.sh/i);
			expect(text).not.toMatch(/Blood Browser gets a (saved login|profile)/i);
		}
	});
});

describe("the Blood Browser docs", () => {
	const PW_DOC = readRepoFile("docs", "pw.md");
	const INDEX = readRepoFile("docs", "runbooks", "INDEX.md");
	const RUNBOOK = readRepoFile("docs", "runbooks", "pw-blood-browser.md");
	const DEVELOPER = readRepoFile("docs", "DEVELOPER.md");

	test("docs/pw.md holds the TLS, attach and second-request sentences unchanged", () => {
		for (const text of [...TLS, ATTACH, SECOND_REQUEST]) expect(PW_DOC).toContain(text);
	});

	test("docs/pw.md names the two things that the check of the program name misses", () => {
		const section = PW_DOC.slice(PW_DOC.indexOf("## Blood Browser"));
		expect(section).toContain("a copy or a hard link with another name");
		expect(section).toContain("a wrapper script");
		expect(section).toContain("file name `blood-browser`");
	});

	test("docs/pw.md names the clean list and the internal callers", () => {
		const section = PW_DOC.slice(PW_DOC.indexOf("## Blood Browser"));
		expect(section).toContain("CLEAN_VERBS");
		for (const caller of ["dg demo", "dg verify", "ssms"]) expect(section).toContain(caller);
	});

	test("the runbook index has one entry for the runbook, and the runbook names the three ways to turn it off", () => {
		expect(INDEX.match(/\(pw-blood-browser\.md\)/g)).toHaveLength(1);
		expect(INDEX).toContain("`team:dg` `component:pw` `type:cli`");
		for (const text of ["dg config set pw.blood false", "DG_PW_BLOOD=0", "--browser=chromium", "- Browser:", "dg pw list", "dg doctor pw"])
			expect(RUNBOOK).toContain(text);
	});

	test("docs/DEVELOPER.md explains the two real-program specs", () => {
		for (const text of ["BLOOD_E2E=1", "DG_BLOOD_BROWSER", "6cd83be6e387386ed6bb9106ce8cf79604e10cb27baed76771a5b1b610de897b", "--unshare-net", "DG_PW_BLOOD=0"])
			expect(DEVELOPER).toContain(text);
		expect(DEVELOPER).toMatch(/skipped run is not a result/i);
	});
});

describe("the Blood Browser decision record", () => {
	const adrName = readdirSync(join(REPO_ROOT, "docs", "adr")).find((name) => name.startsWith("0079-pw-uses-blood-browser-first")) ?? "";
	const adr = adrName ? readRepoFile("docs", "adr", adrName) : "";
	const decision = adrName ? readRepoFile(".agents", "decisions", adrName) : "";

	test("docs/adr and .agents/decisions hold one new file with the same name", () => {
		expect(adrName).not.toBe("");
		expect(readdirSync(join(REPO_ROOT, ".agents", "decisions"))).toContain(adrName);
	});

	test("the decision file covers the four core files and has at most 25 non-blank lines", () => {
		for (const file of ["blood.ts", "blood-fallback.ts", "session.ts", "dispatch.ts"]) expect(decision).toContain(`pkg/skills-cli/src/pw/core/${file}`);
		expect(decision.split("\n").filter((line) => line.trim() !== "").length).toBeLessThanOrEqual(25);
	});

	test("the record holds the version, the SHA-256, the base commit id and a link to ADR 0078", () => {
		for (const text of ["0.1.1", "6cd83be6e387386ed6bb9106ce8cf79604e10cb27baed76771a5b1b610de897b", "9adfbd951b4f278914c1b3a7f0d278632e70c277", "0078-dg-own-browser", "Real program results"])
			expect(adr).toContain(text);
	});
});
