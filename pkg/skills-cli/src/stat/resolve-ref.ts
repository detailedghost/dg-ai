import type { Item } from "./model";

const SEQ = /^#?(\d+)$/;

export function isSeqRef(ref: string): boolean {
	return SEQ.test(ref.trim());
}

function ambiguous(verb: string, ref: string, hits: readonly Item[]): never {
	const list = hits.map((item) => `  ${item.seq} ${item.text}`).join("\n");
	throw new Error(`${verb}: "${ref}" matches ${hits.length} items; be more specific:\n${list}`);
}

export function resolveRef(verb: string, ref: string, items: readonly Item[]): Item {
	const seqMatch = SEQ.exec(ref.trim());
	if (seqMatch) {
		const seq = Number(seqMatch[1]);
		const hit = items.find((item) => item.seq === seq);
		if (!hit) throw new Error(`${verb}: no item ${seq} in this session`);
		return hit;
	}
	const needle = ref.toLowerCase();
	const matches = items.filter((item) => item.text.toLowerCase().includes(needle));
	const open = matches.filter((item) => item.status !== "done");
	if (open.length === 1) return open[0] as Item;
	if (open.length > 1) ambiguous(verb, ref, open);
	if (matches.length === 1) return matches[0] as Item;
	if (matches.length > 1) ambiguous(verb, ref, matches);
	throw new Error(`${verb}: no checklist item matches "${ref}"`);
}
