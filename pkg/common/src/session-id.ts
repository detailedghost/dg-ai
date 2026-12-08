export const SESSION_ENV_VARS = [
	"DG_STAT_SESSION_ID",
	"CLAUDE_CODE_SESSION_ID",
	"CLAUDE_SESSION_ID",
	"CODEX_THREAD_ID",
] as const;

export type SessionEnv = Record<string, string | undefined>;

export function sanitizeSessionId(raw: string): string {
	return raw.replace(/[^A-Za-z0-9_-]/g, "_");
}

export function harnessSessionId(env: SessionEnv): string | null {
	const raw =
		env["CLAUDE_CODE_SESSION_ID"] ||
		env["CLAUDE_SESSION_ID"] ||
		env["CODEX_THREAD_ID"];
	return raw ? sanitizeSessionId(raw) : null;
}

export function resolveSession(env: SessionEnv): { id: string } | null {
	const outer = env["DG_STAT_SESSION_ID"];
	if (outer) return { id: sanitizeSessionId(outer) };
	const id = harnessSessionId(env);
	return id ? { id } : null;
}
