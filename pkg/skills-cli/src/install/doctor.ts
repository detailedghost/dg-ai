import { existsSync } from "node:fs";
import {
	type AutostartDeps,
	activeVersions,
	autostartInstalled,
	defaultAutostartDeps,
	formatMegabytes,
	listDgPluginVersions,
	planPluginCachePrune,
	shellCommand,
	systemdBooted,
	treeContained,
	wslTaskInstalled,
} from "@dg/common/node";
import { blockedText, LAYOUT_TABLE, TWO_USED_RENAME } from "@dg/common/node/layout";
import type { LayoutPlan } from "@dg/common/node/layout-work";
import {
	allowRuleCheck,
	bootstrapCommand,
	skillFilesCheck,
} from "../doctor/checks";
import { CLI_PATH, cliLauncher, writableDirectory } from "../doctor/probes";
import { type CheckResult, type DoctorCheck, type DoctorContext, fail, ok, warn } from "../doctor/types";

type PlanStep = LayoutPlan["steps"][number];

function stepLines(step: PlanStep): string[] {
	const { action, from, to } = step;
	switch (action.kind) {
		case "move":
		case "setAside":
			return [`${from} has not moved to ${to}; run dg-skills install`];
		case "block": {
			if (action.reason === "no-hook") return [`${from} has not moved to ${to}; run dg-skills install`];
			const ends = step.blockEnds ?? { from, to };
			return [blockedText({ reason: action.reason, ...ends, refused: process.platform === "win32" })];
		}
		case "retryPending":
			return step.records.map((record) =>
				existsSync(record.to) && treeContained(record.from, record.to)
					? `${record.from} is copied and waits for removal`
					: `${record.from} is copied but the copy is incomplete; dg keeps it`,
			);
		case "keepUsed":
			return [`${from} and ${to} both hold data; compare them, then remove the one you do not need`];
		case "skip":
		case "absent":
			return [];
	}
}

function layoutFix(steps: LayoutPlan["steps"]): string {
	if (steps.some(({ action }) => action.kind === "block" && action.reason === "two-used")) return TWO_USED_RENAME;
	if (process.platform === "win32") {
		const windowsBlock = steps.find(({ action }) => action.kind === "block" && action.reason === "live-writer");
		if (windowsBlock) return blockedText({ reason: "live-writer", from: windowsBlock.from, to: windowsBlock.to, refused: true });
	}
	return "dg-skills install";
}

async function layoutCheck(ctx: DoctorContext): Promise<CheckResult> {
	const { planLayout, snapshot } = await import("@dg/common/node/layout-work");
	const plan = planLayout(LAYOUT_TABLE, snapshot(ctx.paths, {}), {});
	const lines = [...new Set(plan.steps.flatMap(stepLines))];
	if (plan.steps.every(({ action }) => action.kind === "skip" || action.kind === "absent"))
		return ok("every dg file is in its per-OS folder");
	return warn(lines.join("\n"), layoutFix(plan.steps));
}

export function daemonAutostartCheck(deps: () => AutostartDeps = defaultAutostartDeps): DoctorCheck {
	return {
		id: "daemon-autostart",
		run(ctx) {
			const autostart = deps();
			const kind = autostartInstalled(autostart, ctx.paths, "dg-daemon");
			if (kind) return ok(`the dg daemon starts at login (${kind})`);
			if (wslTaskInstalled(autostart, ctx.paths)) return ok("the dg daemon starts at login (wsl task)");
			const noSystemd = autostart.platform === "linux" && !autostart.env.WSL_DISTRO_NAME && !systemdBooted(autostart);
			return warn(
				"the dg daemon does not start at login",
				noSystemd ? "start at login needs systemd; enable a systemd user manager, then run dg autostart install" : "dg autostart install",
			);
		},
	};
}

export const installChecks: DoctorCheck[] = [
	skillFilesCheck(["pw"]),
	daemonAutostartCheck(),
	{
		id: "cli-binary",
		run(ctx) {
			const dest = cliLauncher(ctx.paths.binDir);
			return existsSync(dest)
				? ok(`${CLI_PATH} is installed`)
				: warn(
						`${CLI_PATH} is not installed`,
						bootstrapCommand(ctx),
					);
		},
	},
	{
		id: "bin-dir",
		run(ctx) {
			const dir = ctx.paths.binDir;
			const result = writableDirectory(dir);
			return result.writable
				? ok(`install directory ${dir} is writable`)
				: fail(
						`install directory ${dir} cannot be used: ${result.reason}`,
						`chmod u+rwx ${shellCommand([result.at])}`,
					);
		},
	},
	{
		id: "plugin-cache",
		run(ctx) {
			const active = activeVersions(ctx.home);
			if (!active)
				return ok("plugin cache not checked: installed_plugins.json unreadable");
			const { remove } = planPluginCachePrune(
				listDgPluginVersions(ctx.home),
				active,
				Date.now(),
			);
			if (remove.length === 0) return ok("no stale dg plugin versions in the Claude plugin cache");
			const bytes = remove.reduce((sum, version) => sum + version.bytes, 0);
			return warn(
				`${remove.length} stale version(s), ${formatMegabytes(bytes)} reclaimable`,
				`${shellCommand([cliLauncher(ctx.paths.binDir)])} install`,
			);
		},
	},
	allowRuleCheck("install"),
	{ id: "layout", run: layoutCheck },
];
