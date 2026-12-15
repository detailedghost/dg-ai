import type { Command } from "commander";

export function registerBackup(program: Command): void {
	const backup = program
		.command("backup")
		.description("age post-quantum keys and cold backups of the dg stores: init, create, list, verify, prune, restore");
	const run = (verb: string, options: Record<string, unknown>, args: string[]) => async (): Promise<void> => {
		const { runBackup } = await import("../backup/run");
		process.exitCode = await runBackup(verb, args, options);
	};
	backup
		.command("init")
		.description("make the age post-quantum key if there is none (recipient in the config folder, identity in the keychain or a 0600 file)")
		.action(async () => run("init", {}, [])());
	backup
		.command("create")
		.description("write one encrypted .db.age copy of each store to <state>/backup")
		.action(async () => run("create", {}, [])());
	backup
		.command("list")
		.description("list the backups, newest first")
		.option("--json", "print JSON")
		.action(async (options: Record<string, unknown>) => run("list", options, [])());
	backup
		.command("verify [file]")
		.description("check a backup (the newest by default); --full decrypts it and runs integrity_check")
		.option("--full", "decrypt with the stored identity and check the database")
		.action(async (file: string | undefined, options: Record<string, unknown>) => run("verify", options, file ? [file] : [])());
	backup
		.command("prune")
		.description("keep the newest copies of each store and remove the rest")
		.option("--keep <n>", "copies to keep per store", "14")
		.action(async (options: Record<string, unknown>) => run("prune", options, [])());
	backup
		.command("restore <file>")
		.description("decrypt a backup to a new file; never over an existing or live file")
		.requiredOption("--out <path>", "where to write the database")
		.action(async (file: string, options: Record<string, unknown>) => run("restore", options, [file])());
}
