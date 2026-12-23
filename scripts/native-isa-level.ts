import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";

const PT_GNU_PROPERTY = 0x6474e553;
const NT_GNU_PROPERTY_TYPE_0 = 5;
const X86_ISA_1_NEEDED = 0xc0008002;
const LEVELS = ["x86-64-baseline", "x86-64-v2", "x86-64-v3", "x86-64-v4"] as const;

export type IsaLevel = (typeof LEVELS)[number];

function align(value: number, to: number): number {
	return Math.ceil(value / to) * to;
}

export function neededIsaLevel(elf: Uint8Array): IsaLevel | null {
	const view = new DataView(elf.buffer, elf.byteOffset, elf.byteLength);
	const isElf64 = elf.length > 0x40 && view.getUint32(0, false) === 0x7f454c46 && elf[4] === 2 && elf[5] === 1;
	if (!isElf64) throw new Error("not a 64-bit little-endian ELF file");

	const phoff = Number(view.getBigUint64(0x20, true));
	const phentsize = view.getUint16(0x36, true);
	const phnum = view.getUint16(0x38, true);
	let needed = 0;
	for (let i = 0; i < phnum; i++) {
		const header = phoff + i * phentsize;
		if (view.getUint32(header, true) !== PT_GNU_PROPERTY) continue;
		const start = Number(view.getBigUint64(header + 8, true));
		const end = start + Number(view.getBigUint64(header + 32, true));
		let note = start;
		while (note + 12 <= end) {
			const nameSize = view.getUint32(note, true);
			const descSize = view.getUint32(note + 4, true);
			const type = view.getUint32(note + 8, true);
			const desc = note + 12 + align(nameSize, 4);
			if (type === NT_GNU_PROPERTY_TYPE_0) {
				let property = desc;
				while (property + 8 <= desc + descSize) {
					const propertyType = view.getUint32(property, true);
					const dataSize = view.getUint32(property + 4, true);
					if (propertyType === X86_ISA_1_NEEDED) needed |= view.getUint32(property + 8, true);
					property += 8 + align(dataSize, 8);
				}
			}
			note = desc + align(descSize, 8);
		}
	}
	if (needed === 0) return null;
	return LEVELS[31 - Math.clz32(needed & 0xf)] ?? null;
}

export function checkIsaLevel(path: string, max: IsaLevel): string | null {
	const needed = neededIsaLevel(readFileSync(path));
	if (needed === null || LEVELS.indexOf(needed) <= LEVELS.indexOf(max)) {
		console.log(`${path}: needs ${needed ?? "no ISA level"}, the floor is ${max}`);
		return null;
	}
	return `${path} needs ${needed} but the floor is ${max}. A CPU below ${needed} cannot start it. Build it on ubuntu-24.04: the amd64v3 variant of glibc on newer runners stamps ${needed} on every link.`;
}

export function run(argv: readonly string[]): number {
	try {
		const { values, positionals } = parseArgs({
			args: [...argv],
			options: { max: { type: "string", default: "x86-64-v2" } },
			allowPositionals: true,
		});
		const max = LEVELS.find((level) => level === values.max);
		if (!max) throw new Error(`--max must be one of ${LEVELS.join(", ")}`);
		if (positionals.length === 0) throw new Error("usage: native-isa-level.ts <file>... [--max x86-64-v2]");
		const failures = positionals.flatMap((path) => checkIsaLevel(path, max) ?? []);
		for (const failure of failures) console.error(`::error::${failure}`);
		return failures.length === 0 ? 0 : 1;
	} catch (error) {
		console.error(error instanceof Error ? error.message : error);
		return 1;
	}
}

if (import.meta.main) process.exitCode = run(Bun.argv.slice(2));
