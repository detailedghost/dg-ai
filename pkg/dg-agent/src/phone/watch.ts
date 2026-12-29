/** Unread ids to leave unread. `--new` skips whatever was already unread when watch started. The default prints that backlog. */
export function watchSkipIds(existingUnreadIds: readonly string[], onlyNew: boolean): ReadonlySet<string> | undefined {
	if (!onlyNew) return undefined;
	return new Set(existingUnreadIds);
}

export const WATCH_CUTOFF_ENV = "DG_PHONE_WATCH_CUTOFF";

const CUTOFF_PATTERN = /^(\d{1,15}):(\d{1,15})$/;

/** The `--new` cutoff that the native watch handed over, as `<last row>:<received at>`. It is removed from `env` so no child inherits it. */
export function takeWatchCutoff(env: Record<string, string | undefined> | undefined): { row: number; at: number } | undefined {
	const value = env?.[WATCH_CUTOFF_ENV];
	if (env) delete env[WATCH_CUTOFF_ENV];
	const match = value === undefined ? null : CUTOFF_PATTERN.exec(value);
	return match ? { row: Number(match[1]), at: Number(match[2]) } : undefined;
}
