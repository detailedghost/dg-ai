import { readEnvNumber } from "../utils/env";

/** Default cap on concurrently registered sessions, overridable via DG_MAX_SESSIONS. */
export const SESSION_MAX_ACTIVE_DEFAULT = 256;

/** Refusal text once the registry holds the session cap. */
export function sessionCapacityRefusal(activeCount: number): string | undefined {
	const maxSessions = readEnvNumber(process.env, "DG_MAX_SESSIONS", SESSION_MAX_ACTIVE_DEFAULT);
	return activeCount >= maxSessions
		? `refused: daemon already holds the maximum of ${maxSessions} active sessions`
		: undefined;
}
