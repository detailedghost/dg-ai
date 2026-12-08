import { SESSION_ENV_VARS } from "@dg/common";

export function sessionEnv(id?: string): Record<string, string> {
	const env: Record<string, string> = {};
	for (const name of SESSION_ENV_VARS) env[name] = "";
	if (id) env["CLAUDE_CODE_SESSION_ID"] = id;
	return env;
}
