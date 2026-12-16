import { readFileSync } from "node:fs";
import { cliInvocation } from "../utils/daemon-harness";
import { configPathOf } from "../utils/service-daemon";
import { trackChild } from "../utils/child-registry";

export type RunResult = { code: number; stdout: string; stderr: string };

export async function runCli(
	dgHome: string,
	args: string[],
	options: { port?: number; cwd?: string; env?: Record<string, string> } = {},
): Promise<RunResult> {
	const { argv, env } = cliInvocation(dgHome, args, options.port ?? 0, options.env);
	const proc = trackChild(Bun.spawn(argv, {
		env,
		cwd: options.cwd,
		stdout: "pipe",
		stderr: "pipe",
	}));
	const [stdout, stderr, code] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	return { code, stdout, stderr };
}

export const readConfigFile = (dgHome: string): unknown =>
	JSON.parse(readFileSync(configPathOf(dgHome), "utf8"));

export const lines = (text: string): string[] =>
	text.length === 0 ? [] : text.replace(/\n$/, "").split("\n");
