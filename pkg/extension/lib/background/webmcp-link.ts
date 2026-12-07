import {
	declaredToolNames,
	describeError,
	parseWebMcpMetadata,
	WEBMCP_ORIGIN_MAX_CHARS,
	WEBMCP_SCRIPT_MAX_BYTES,
} from "@dg/common";

export type LinkFetch = (url: string, init: RequestInit) => Promise<Response>;

/** One script as fetched from a link, before the person has approved anything. */
export type FetchedWebMcpLink = {
	code: string;
	name: string;
	matches: string[];
	tools: string[];
	bytes: number;
	sha256: string;
	fetchedFrom: string;
	movedToHost: string | undefined;
};

const FETCH_TIMEOUT_MS = 15_000;
const NAME_MAX_CHARS = 100;
const GITHUB_HOSTS = new Set(["github.com", "www.github.com"]);
const SCRIPT_TYPES = new Set(["application/javascript", "application/x-javascript", "application/ecmascript"]);

function parseHttps(link: string): URL {
	let url: URL;
	try {
		url = new URL(link.trim());
	} catch {
		throw new Error("That is not a link. Enter a full https:// address.");
	}
	if (url.protocol !== "https:") throw new Error("Only https links are allowed.");
	if (url.username !== "" || url.password !== "") throw new Error("A link with credentials is not allowed.");
	if (url.href.length > WEBMCP_ORIGIN_MAX_CHARS) throw new Error(`The link is longer than ${WEBMCP_ORIGIN_MAX_CHARS} characters.`);
	return url;
}

/** Validates an https link and turns a GitHub blob page link into the raw file link. */
export function rawLinkOf(link: string): string {
	const url = parseHttps(link);
	if (!GITHUB_HOSTS.has(url.hostname)) return url.href;
	const [owner, repo, kind, ...rest] = url.pathname.split("/").filter(Boolean);
	if (kind !== "blob" || !owner || !repo || rest.length < 2) return url.href;
	return `https://raw.githubusercontent.com/${owner}/${repo}/${rest.join("/")}`;
}

function assertScriptType(contentType: string | null): void {
	const type = contentType?.split(";")[0]?.trim().toLowerCase() ?? "";
	const ok = SCRIPT_TYPES.has(type) || type === "text/javascript" || (type.startsWith("text/") && type !== "text/html");
	if (!ok) throw new Error(`The link does not serve a script (content type ${type || "missing"}).`);
}

function tooBig(): Error {
	return new Error(`The script is larger than ${WEBMCP_SCRIPT_MAX_BYTES} bytes.`);
}

async function readCapped(response: Response): Promise<Uint8Array> {
	const declared = Number(response.headers.get("content-length"));
	if (Number.isFinite(declared) && declared > WEBMCP_SCRIPT_MAX_BYTES) throw tooBig();
	const reader = response.body?.getReader();
	if (!reader) return new Uint8Array();
	const chunks: Uint8Array[] = [];
	let total = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		total += value.length;
		if (total > WEBMCP_SCRIPT_MAX_BYTES) {
			void reader.cancel();
			throw tooBig();
		}
		chunks.push(value);
	}
	const bytes = new Uint8Array(total);
	let at = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, at);
		at += chunk.length;
	}
	return bytes;
}

function fallbackName(url: URL): string {
	const file = url.pathname.split("/").filter(Boolean).pop() ?? "";
	return (file.replace(/\.(?:min\.)?[a-z]+$/i, "") || url.hostname).slice(0, NAME_MAX_CHARS);
}

/** Fetches one https link once and reads its metadata; nothing is stored. */
export async function fetchWebMcpLink(
	link: string,
	{ fetch: get = (url, init) => fetch(url, init), digest }: { fetch?: LinkFetch; digest: (text: string) => Promise<string> },
): Promise<FetchedWebMcpLink> {
	const requested = new URL(rawLinkOf(link));
	let response: Response;
	try {
		response = await get(requested.href, {
			credentials: "omit",
			redirect: "follow",
			cache: "no-store",
			referrerPolicy: "no-referrer",
			signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
		});
	} catch (error) {
		throw new Error(`Could not fetch the link: ${describeError(error)}`);
	}
	const final = parseHttps(response.url || requested.href);
	if (!response.ok) throw new Error(`The server answered ${response.status}.`);
	assertScriptType(response.headers.get("content-type"));
	const bytes = await readCapped(response);
	let code: string;
	try {
		code = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
	} catch {
		throw new Error("The link does not serve text.");
	}
	const metadata = parseWebMcpMetadata(code);
	return {
		code,
		name: (metadata.name ?? fallbackName(final)).slice(0, NAME_MAX_CHARS),
		matches: metadata.matches,
		tools: declaredToolNames(code),
		bytes: bytes.length,
		sha256: await digest(code),
		fetchedFrom: final.href,
		movedToHost: final.hostname === requested.hostname ? undefined : final.hostname,
	};
}
