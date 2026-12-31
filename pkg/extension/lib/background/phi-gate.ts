import type { CapturePass } from "./site-allow-prompt";

/** read covers page data; hide covers titles, addresses and element names. */
export type PhiQuestion = "read" | "hide";

/** The PHI state and the site approval of each page and frame that one request uses. Every injection, input and reply passes it. */
export type PhiGate = {
	/** The moment of the PHI state when the request began. */
	readonly since: number;
	/** True when the page is hidden from the agent. The first answer for an address stands for the whole request. Gates that enter together can share one pass. */
	enter(url: string | undefined, question: PhiQuestion, pass?: CapturePass): Promise<boolean>;
	/** Adds an address whose page the request acts in or shows. */
	use(url: string | undefined, question?: PhiQuestion): void;
	/** Adds an address for the revoke check alone, for example one that the request opens. */
	watch(url: string): void;
	/** Adds a grant that the request relies on; revoked tells if the person took it back since the request read it. */
	rely(revoked: () => boolean): void;
	/** Adds a check that each pass of open asks again. Its text shuts the gate, and refusal gives it. */
	require(check: () => Promise<string | undefined>): void;
	/** Why a required check shut the gate. */
	readonly refusal: string | undefined;
	/** True while each address that was open to the agent still is; false stays false. A pass counts only when no PHI state changed while it ran. Calls that wait at the same time share one pass, which begins after each of them. */
	open(): Promise<boolean>;
	/** True when a PHI state changed since the last pass of open; it needs no wait. */
	changed(): boolean;
	/** True when the person revoked the site of an address or a grant that the request uses; it needs no wait, so it can be the last check. */
	revoked(): boolean;
	/** Aborts when the person revokes something that the request uses, so an action that waits in the page stops. */
	readonly ended: AbortSignal;
	/** Aborts ended if revoked is true now. */
	atRevoke(): void;
	/** One answer for an address that the request only names; open does not ask it again, and revoked counts it. A check that fails is a yes. */
	hides(url: string | undefined, question?: PhiQuestion, pass?: CapturePass): Promise<boolean>;
	/** True when the request entered a hidden page. */
	readonly entersHidden: boolean;
	/** True when a read check failed, so a hidden answer may not mean that the page is on a PHI site. */
	readonly unsure: boolean;
};

/** True when the address before a browser error or the address of the tab now is hidden, or when either cannot be told. */
export async function hiddenAround(gate: PhiGate, before: string | undefined, live: () => Promise<{ url?: string }>, question: PhiQuestion): Promise<boolean> {
	const after = await live().catch(() => undefined);
	for (const url of [before, after?.url]) if (url === undefined || (await gate.hides(url, question))) return true;
	return false;
}

const MAX_PASSES = 5;

/** moment moves with each change of the PHI state. */
export function createPhiGate(decide: (url: string | undefined, question: PhiQuestion, pass?: CapturePass) => Promise<boolean>, revoked: (url: string) => boolean = () => false, moment: () => number = () => 0): PhiGate {
	const since = moment();
	const hidden = new Set<string | undefined>();
	const used = new Map<string | undefined, PhiQuestion>();
	const touched = new Set<string>();
	const relied: (() => boolean)[] = [];
	const required: (() => Promise<string | undefined>)[] = [];
	let refusal: string | undefined;
	const ended = new AbortController();
	const isRevoked = () => [...touched].some(revoked) || relied.some((revokedSince) => revokedSince());
	let shut = false;
	let unsure = false;
	const ask = (url: string | undefined, question: PhiQuestion, pass?: CapturePass) => decide(url, question, pass).catch(() => (unsure = true));
	const use = (url: string | undefined, question: PhiQuestion = "read") => {
		if (url !== undefined) touched.add(url);
		if (!hidden.has(url) && used.get(url) !== "read") used.set(url, question);
	};
	let passedAt: number | undefined;
	let running: Promise<boolean> | undefined;
	let waiting: Promise<boolean> | undefined;
	const check = async () => {
		for (let passes = 0; !shut && passes < MAX_PASSES; passes++) {
			const began = moment();
			const pass: CapturePass = {};
			const answers = await Promise.all([...used].map(([url, question]) => ask(url, question, pass)));
			refusal = (await Promise.all(required.map((check) => check()))).find((text) => text !== undefined);
			if (refusal !== undefined || answers.includes(true)) break;
			if (moment() === began) {
				passedAt = began;
				return !shut;
			}
		}
		shut = true;
		return false;
	};
	return {
		since,
		use,
		watch: (url) => void touched.add(url),
		rely: (revokedSince) => void relied.push(revokedSince),
		require: (check) => void required.push(check),
		get refusal() {
			return refusal;
		},
		revoked: isRevoked,
		changed: () => passedAt !== moment(),
		ended: ended.signal,
		atRevoke: () => void (isRevoked() && ended.abort()),
		async enter(url, question, pass) {
			if (url !== undefined) touched.add(url);
			if (hidden.has(url)) return true;
			if (used.has(url)) {
				use(url, question);
				return false;
			}
			if (await ask(url, question, pass)) hidden.add(url);
			else use(url, question);
			return hidden.has(url);
		},
		open() {
			waiting ??= (running ?? Promise.resolve()).then(() => {
				waiting = undefined;
				running = check();
				return running;
			});
			return waiting;
		},
		hides(url, question = "hide", pass) {
			if (url !== undefined) touched.add(url);
			return ask(url, question, pass);
		},
		get entersHidden() {
			return hidden.size > 0;
		},
		get unsure() {
			return unsure;
		},
	};
}
