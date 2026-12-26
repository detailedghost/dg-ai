import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { COMMANDS } from "../../../src/pw/commands/index";
import { normalize, parse } from "../../../src/pw/core/args";
import type { LaunchSpec } from "../../../src/pw/core/browser";
import { dispatch } from "../../../src/pw/core/dispatch";
import type { PhiList } from "../../../src/pw/core/phi-guard";
import { openSession, prepareVerb, type Session } from "../../../src/pw/core/session";

export type Rig = {
	session: Session;
	run(...argv: string[]): Promise<string>;
	set(next: string[]): void;
	fail(message: string | undefined): void;
	out: string;
	files(): string[];
	close(): Promise<void>;
};

export type RigOptions = { executable: string; profile?: string; env?: Record<string, string>; storageState?: string };

const withEnv = async <T>(env: Record<string, string>, work: () => Promise<T>): Promise<T> => {
	const before = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
	Object.assign(process.env, env);
	try {
		return await work();
	} finally {
		for (const [key, value] of Object.entries(before)) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
};

/** A pw session over `openSession` and `prepareVerb`, the same assembly as the daemon, with a list that the test sets. */
export async function openRig(root: string, id: number, initial: string[], options: RigOptions): Promise<Rig> {
	let current = initial;
	let failure: string | undefined;
	const list: PhiList = { get: () => current, refresh: () => current, failure: () => failure };
	const out = path.join(root, `o${id}`);
	mkdirSync(out, { recursive: true });
	const spec: LaunchSpec = {
		name: "round2",
		key: `round2-${id}`,
		socketPath: path.join(out, "s.sock"),
		cwd: out,
		outputDir: out,
		mode: "local",
		browser: "chromium",
		executablePath: options.executable,
		headless: true,
		scratch: options.profile === undefined,
		codegen: false,
		profileDir: options.profile ?? null,
		...(options.storageState ? { storageState: options.storageState } : {}),
	};
	const session = await withEnv(options.env ?? {}, () => openSession(spec, list));
	const run = async (...argv: string[]): Promise<string> => {
		const args = normalize(argv);
		const entry = COMMANDS.find((candidate) => candidate.spec.name === args[0]);
		if (!entry) throw new Error(`no verb ${args[0]}`);
		const gate = await prepareVerb(session, list);
		try {
			const result = await dispatch((await entry.load()).default as never, entry.spec, parse(args, entry.spec), session.ctx, { raw: false, codegen: false, state: session.state, ...gate });
			let text = result.text;
			for (const match of text.matchAll(/\[Snapshot\]\(([^)]+)\)/g)) if (existsSync(match[1] as string)) text += `\n${readFileSync(match[1] as string, "utf8")}`;
			return text;
		} catch (error) {
			return `THROW ${(error as Error).message}`;
		}
	};
	const files = () => readdirSync(out).filter((name) => name !== "s.sock");
	return { session, run, set: (next) => void (current = next), fail: (message) => void (failure = message === undefined ? undefined : `config.toml cannot be read: ${message}`), out, files, close: () => session.handle.close() };
}

export const savedBytes = (rig: Rig): string =>
	rig
		.files()
		.map((name) => {
			try {
				return readFileSync(path.join(rig.out, name), "utf8");
			} catch {
				return "";
			}
		})
		.join("\n");
