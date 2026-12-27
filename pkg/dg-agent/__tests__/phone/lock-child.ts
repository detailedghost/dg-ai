import { appendFileSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tryFileLock } from "../../src/phone/file-lock";

const [root, name, mode, label] = process.argv.slice(2) as [string, string, string, string];
const at = (file: string) => join(root, `${label}.${file}`);

function pauseAt(point: string): void {
	writeFileSync(at(point), "");
	while (!existsSync(at(`${point}.go`))) Bun.sleepSync(2);
}

function attempt(tries: number): (() => void) | undefined {
	for (let i = 0; i < tries; i += 1) {
		const release = tryFileLock(root, name);
		if (release) return release;
	}
	return undefined;
}

if (mode === "break") {
	tryFileLock(root, name, undefined, { beforeMove: () => pauseAt("before"), afterMove: () => pauseAt("after") });
	writeFileSync(at("done"), "");
} else if (mode === "hold") {
	const release = attempt(3);
	writeFileSync(at(release ? "owner" : "refused"), "");
	while (!existsSync(at("stop"))) Bun.sleepSync(2);
	release?.();
} else if (mode === "crash") {
	const deadline = Date.now() + 10_000;
	while (Date.now() < deadline) {
		if (!tryFileLock(root, name)) {
			Bun.sleepSync(Math.random() * 2);
			continue;
		}
		const busy = join(root, "busy");
		try {
			writeFileSync(busy, label, { flag: "wx" });
		} catch {
			appendFileSync(join(root, "overlaps"), `${label}\n`);
		}
		Bun.sleepSync(Math.random() * 2);
		rmSync(busy, { force: true });
		appendFileSync(join(root, "turns"), `${label}\n`);
		process.exit(0);
	}
	process.exit(3);
}
