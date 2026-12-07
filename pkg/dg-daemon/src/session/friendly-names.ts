export const COLORS = [
	"amber", "azure", "beige", "black", "blue", "bronze", "brown", "coral",
	"crimson", "cyan", "denim", "emerald", "golden", "gray", "green", "indigo",
	"ivory", "jade", "khaki", "lemon", "lilac", "lime", "maroon", "mint",
	"navy", "olive", "orange", "peach", "pink", "plum", "purple", "red",
	"rose", "ruby", "russet", "sage", "scarlet", "silver", "tan", "teal",
	"violet", "white", "yellow", "ochre", "pearl", "cobalt", "copper", "sand",
] as const;

export const ANIMALS = [
	"badger", "beaver", "bison", "camel", "cobra", "condor", "coyote", "crane",
	"dingo", "dolphin", "eagle", "falcon", "ferret", "finch", "fox", "gecko",
	"gibbon", "heron", "hornet", "ibis", "jackal", "jaguar", "koala", "lemur",
	"lynx", "magpie", "marten", "moose", "newt", "ocelot", "orca", "otter",
	"owl", "panda", "parrot", "pelican", "puffin", "quail", "raven", "robin",
	"salmon", "seal", "sparrow", "stoat", "swan", "tiger", "walrus", "wolf",
] as const;

const DRAWS = 20;

/** A unique two-word name; falls back to a numeric suffix when random draws keep colliding. */
export function generateFriendlyName(
	taken: ReadonlySet<string>,
	random: () => number = Math.random,
): string {
	const pick = <T>(words: readonly T[]): T =>
		words[Math.floor(random() * words.length)] as T;
	let name = `${pick(COLORS)}-${pick(ANIMALS)}`;
	for (let draw = 1; taken.has(name) && draw < DRAWS; draw++) {
		name = `${pick(COLORS)}-${pick(ANIMALS)}`;
	}
	if (!taken.has(name)) return name;
	let n = 2;
	while (taken.has(`${name}-${n}`)) n++;
	return `${name}-${n}`;
}
