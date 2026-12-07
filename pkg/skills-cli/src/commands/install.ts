import type { Command } from "commander";
import type { InstallOptions } from "../install/cli";

export function registerInstall(program: Command): void {
	const install = program
		.command("install")
		.description(
			"stage the dg-ai-extension for loading + install the compiled dg program and its launcher, or copy skill instruction files with --skills-only",
		)
		.argument(
			"[target]",
			"chrome (default; serves Brave/Edge/Vivaldi) | firefox",
		)
		.option("--local", "build from pkg/extension instead of the GitHub release")
		.option("--repo <path>", "dg repo to build from (default: search up from cwd)")
		.option(
			"--cli-only",
			"install the dg program and its launcher; skip the extension",
		)
		.option(
			"--agent-only",
			"install the dg program and its launcher; skip the extension, for a non-Claude agent that only needs phone",
		)
		.option(
			"--skills-only",
			"copy plugins/dg/skills instruction files only; fetch no binaries and run no skill content",
		)
		.option(
			"--dest <path>",
			"directory for --skills-only (default: $DG_SKILLS_DEST, else the skills folder in the dg data dir)",
		)
		.option(
			"--keep-cache",
			"leave old dg plugin versions in the Claude plugin cache",
		)
		.option(
			"--with-recommended",
			"also install the recommended third-party plugins from the marketplace: unslop, mattpocock-skills",
		)
		.option(
			"--no-autostart",
			"do not register the dg daemon to start at login or start it now (also: DG_AUTOSTART=0); ignored by --agent-only and --skills-only",
		)
		.option(
			"--version <x.y.z>",
			"pin every part to the vX.Y.Z release instead of the newest; fails before any change if a pinned release does not exist",
		)
		.action(async (target: string | undefined, opts: InstallOptions) => {
			const { runInstall } = await import("../install/cli");
			await runInstall(target, opts);
		});

	install
		.command("launchers", { hidden: true })
		.description("install the compiled dg of this release and point the dg launcher at it")
		.action(async () => {
			const { writeCurrentLaunchers } = await import("../install/cli");
			await writeCurrentLaunchers();
		});
}
