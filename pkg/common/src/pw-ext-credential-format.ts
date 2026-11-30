import { fail, requireRecord, requireString } from "./assert";
import { CREDENTIAL_NAME_PATTERN, validateCredentialMeta, validateCredentialValue } from "./credentials-format";

/** Store prefix of every value that pw --ext credential save writes. */
export const PW_EXT_CREDENTIAL_PREFIX = "pw";
export const PW_EXT_CREDENTIAL_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/;
export const PW_EXT_CREDENTIAL_SITE = /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/;
export const PW_EXT_CREDENTIAL_SOURCES = ["cookie", "header", "local", "session"] as const;
export type PwExtCredentialSource = (typeof PW_EXT_CREDENTIAL_SOURCES)[number];

/** The store name of a saved value: pw/<registrable domain>/<name>. */
export function pwExtCredentialName(site: string, name: string): string {
	const full = `${PW_EXT_CREDENTIAL_PREFIX}/${site}/${name}`;
	if (!PW_EXT_CREDENTIAL_SITE.test(site) || !PW_EXT_CREDENTIAL_NAME.test(name) || !CREDENTIAL_NAME_PATTERN.test(full))
		fail("credential site or name is not valid");
	return full;
}

/** Checks the extension-to-daemon store frame; no failure message echoes the value. */
export function validatePwExtCredentialStore(value: Record<string, unknown>, path: string): void {
	requireString(value.token, `${path}.token`, { nonEmpty: true });
	requireString(value.requestId, `${path}.requestId`, { nonEmpty: true });
	if ((value.requestId as string).length > 128) fail(`${path}.requestId is too long`);
	requireString(value.site, `${path}.site`, { nonEmpty: true });
	requireString(value.name, `${path}.name`, { nonEmpty: true });
	pwExtCredentialName(value.site as string, value.name as string);
	try {
		validateCredentialValue(value.value);
	} catch {
		fail(`${path}.value must be a non-empty string within the credential size limit`);
	}
	requireRecord(value.meta, `${path}.meta`);
	validateCredentialMeta(value.meta);
}

/** Checks the daemon's reply to a store frame. */
export function validatePwExtCredentialStored(value: Record<string, unknown>, path: string): void {
	requireString(value.requestId, `${path}.requestId`, { nonEmpty: true });
	if (typeof value.ok !== "boolean") fail(`${path}.ok must be a boolean`);
	if (value.name !== undefined) requireString(value.name, `${path}.name`);
	if (value.error !== undefined) requireString(value.error, `${path}.error`, { nonEmpty: true });
}

/** Splits a stored name pw/<site>/<name> into its parts; throws when it is not one. */
export function parsePwExtCredentialRef(ref: string): { site: string; name: string } {
	const [prefix, site, name, ...rest] = ref.split("/");
	if (prefix !== PW_EXT_CREDENTIAL_PREFIX || site === undefined || name === undefined || rest.length > 0)
		fail("credential must be a stored name such as pw/example.org/login");
	pwExtCredentialName(site, name);
	return { site, name };
}

/** Checks the extension's request to read one stored pw/ credential. */
export function validatePwExtCredentialRead(value: Record<string, unknown>, path: string): void {
	requireString(value.token, `${path}.token`, { nonEmpty: true });
	requireString(value.requestId, `${path}.requestId`, { nonEmpty: true });
	if ((value.requestId as string).length > 128) fail(`${path}.requestId is too long`);
	requireString(value.name, `${path}.name`, { nonEmpty: true });
	parsePwExtCredentialRef(value.name as string);
	requireString(value.site, `${path}.site`, { nonEmpty: true });
	if (!PW_EXT_CREDENTIAL_SITE.test(value.site as string)) fail(`${path}.site must be a registrable domain such as example.org`);
	if (value.check !== undefined && value.check !== true) fail(`${path}.check must be true when set`);
}

/** Checks the daemon's reply to a read frame: exactly one of a value, a checked mark (for a check read) or an error, and no failure message echoes the value. */
export function validatePwExtCredentialValue(value: Record<string, unknown>, path: string): void {
	requireString(value.requestId, `${path}.requestId`, { nonEmpty: true });
	if (typeof value.ok !== "boolean") fail(`${path}.ok must be a boolean`);
	if (value.ok) {
		if (value.error !== undefined) fail(`${path} must hold no error when ok`);
		if (value.checked !== undefined) {
			if (value.checked !== true || value.value !== undefined) fail(`${path} must hold either a value or a checked mark`);
			return;
		}
		if (value.value === undefined) fail(`${path} must hold a value when ok`);
		try {
			validateCredentialValue(value.value);
		} catch {
			fail(`${path}.value must be a non-empty string within the credential size limit`);
		}
		return;
	}
	if (value.value !== undefined) fail(`${path} must not hold a value when not ok`);
	requireString(value.error, `${path}.error`, { nonEmpty: true });
}
