import { describe, expect, it } from "bun:test";
import {
	ANIMALS,
	COLORS,
	generateFriendlyName,
} from "../../src/session/friendly-names";

const fixed = (value: number) => () => value;

describe("generateFriendlyName", () => {
	it("joins a color and an animal with a hyphen", () => {
		const name = generateFriendlyName(new Set(), fixed(0));

		expect(name).toBe(`${COLORS[0]}-${ANIMALS[0]}`);
	});

	it("picks different words for different random values", () => {
		const first = generateFriendlyName(new Set(), fixed(0));
		const last = generateFriendlyName(new Set(), fixed(0.999));

		expect(last).not.toBe(first);
	});

	it("skips a name that a live session already holds", () => {
		const taken = new Set([`${COLORS[0]}-${ANIMALS[0]}`]);
		const values = [0, 0, 0.5, 0.5];
		const random = () => values.shift() ?? 0.5;

		const name = generateFriendlyName(taken, random);

		expect(taken.has(name)).toBe(false);
	});

	it("appends a number once every random draw collides", () => {
		const taken = new Set([`${COLORS[0]}-${ANIMALS[0]}`]);

		const name = generateFriendlyName(taken, fixed(0));

		expect(name).toBe(`${COLORS[0]}-${ANIMALS[0]}-2`);
	});

	it("counts past numbers that are also taken", () => {
		const base = `${COLORS[0]}-${ANIMALS[0]}`;
		const taken = new Set([base, `${base}-2`]);

		expect(generateFriendlyName(taken, fixed(0))).toBe(`${base}-3`);
	});

	it("uses lowercase letters only in the word lists", () => {
		for (const word of [...COLORS, ...ANIMALS]) expect(word).toMatch(/^[a-z]+$/);
	});

	it("keeps the word lists free of duplicates", () => {
		expect(new Set(COLORS).size).toBe(COLORS.length);
		expect(new Set(ANIMALS).size).toBe(ANIMALS.length);
	});
});
