/** Unread ids to leave unread. `--new` skips whatever was already unread when watch started. The default prints that backlog. */
export function watchSkipIds(existingUnreadIds: readonly string[], onlyNew: boolean): ReadonlySet<string> | undefined {
	if (!onlyNew) return undefined;
	return new Set(existingUnreadIds);
}

export const WATCH_CUTOFF_ENV = "DG_PHONE_WATCH_CUTOFF";

const MAX_HANDED_IDS = 1000;
const HANDED_ID = /^[A-Za-z0-9._:-]{1,200}$/;

/** The unread ids that the native watch saw at its start, as `v1:<id>,<id>`. It is removed from `env` so no child inherits it; a value of another form is ignored. */
export function takeWatchCutoff(env: Record<string, string | undefined> | undefined): ReadonlySet<string> | undefined {
	const value = env?.[WATCH_CUTOFF_ENV];
	if (env) delete env[WATCH_CUTOFF_ENV];
	if (value === undefined || !value.startsWith("v1:")) return undefined;
	const body = value.slice(3);
	const ids = body === "" ? [] : body.split(",");
	if (ids.length > MAX_HANDED_IDS || !ids.every((id) => HANDED_ID.test(id))) return undefined;
	return new Set(ids);
}
