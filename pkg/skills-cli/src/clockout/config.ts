import { DgCliError, dateInTimeZone } from "@dg/common";
import { type SecretRef, isSecretRef, readDgToml } from "@dg/common/node/dg-toml";

export type ClockoutSettings = {
	apiKeyCredential: string | undefined;
	workspaceId: string;
	region: string;
	timeZone: string;
	defaultProject: string;
};

export type ConfigDeps = {
	env?: Record<string, string | undefined>;
	resolveSecret?: (name: string) => Promise<string | undefined>;
};

const REGION_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const KEY = "plugins.clockout.settings.api_key";

function text(settings: Record<string, unknown>, key: string): string {
	const value = settings[key];
	if (value === undefined) return "";
	if (typeof value !== "string") throw new DgCliError(`plugins.clockout.settings.${key} must be a string`);
	return value.trim();
}

export function readSettings(env: ConfigDeps["env"] = process.env): ClockoutSettings {
	const settings = readDgToml(env).plugins.clockout?.settings ?? {};
	return {
		apiKeyCredential: isSecretRef(settings.api_key) ? (settings.api_key as SecretRef).credential : undefined,
		workspaceId: text(settings, "workspace_id"),
		region: text(settings, "region"),
		timeZone: text(settings, "time_zone"),
		defaultProject: text(settings, "default_project"),
	};
}

export function apiBaseUrl(region: string): string {
	if (region === "") return "https://api.clockify.me/api/v1";
	if (!REGION_PATTERN.test(region))
		throw new DgCliError("plugins.clockout.settings.region must be a regional subdomain of lowercase letters, digits and hyphens");
	return `https://${region}.clockify.me/api/v1`;
}

async function storedSecret(name: string): Promise<string | undefined> {
	const { createCredentialClient, resolveDgPaths } = await import("@dg/common/node");
	const client = createCredentialClient({ paths: resolveDgPaths() });
	try {
		return (await client.get(name))?.value;
	} finally {
		client.close();
	}
}

export async function resolveApiKey(settings: ClockoutSettings, deps: ConfigDeps = {}): Promise<string> {
	const name = settings.apiKeyCredential;
	if (name === undefined)
		throw new DgCliError(`${KEY} is not set. Next: run dg credentials set <name>, then dg config set ${KEY} --credential <name>.`);
	const value = await (deps.resolveSecret ?? storedSecret)(name);
	if (!value)
		throw new DgCliError(`Credential ${name} has no value. Next: run dg credentials set ${name}.`);
	return value;
}

export function effectiveTimeZone(...candidates: (string | undefined)[]): string {
	const zone = candidates.find((candidate) => candidate) ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
	dateInTimeZone(new Date(), zone);
	return zone;
}
