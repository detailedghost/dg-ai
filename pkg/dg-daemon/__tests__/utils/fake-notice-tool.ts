import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";

/** A `powershell.exe` and a `notify-send` that write one line for each notice, first in PATH; the env also lifts the NODE_ENV=test fence. */
export function fakeNoticeTool(dir: string): { env: Record<string, string>; count(): number; text(): string } {
	const bin = join(dir, "notice-bin");
	const log = join(dir, "notices.log");
	mkdirSync(bin, { recursive: true });
	for (const name of ["powershell.exe", "notify-send", "osascript"]) {
		const path = join(bin, name);
		writeFileSync(path, `#!/bin/sh\nprintf 'notice %s\\n' "$*" | tr '\\n' ' ' >> '${log}'\nprintf '\\n' >> '${log}'\n`);
		chmodSync(path, 0o755);
	}
	const text = () => (existsSync(log) ? readFileSync(log, "utf8") : "");
	return {
		env: { PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`, NODE_ENV: "production" },
		count: () => text().split("\n").filter(Boolean).length,
		text,
	};
}
