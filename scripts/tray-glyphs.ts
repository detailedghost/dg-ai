#!/usr/bin/env bun
/** Bakes Latin-1 glyph outlines of pinned Roboto faces into the binary format of native/spikes/tray-type/GlyphData.bin. */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parseArgs } from "node:util";

type FaceId = "regular" | "bold" | "mono" | "light";
type FontPin = {
	id: FaceId;
	flag: string;
	name: string;
	version: string;
	source: string;
	sha256: string;
	glyphs: number[] | null;
};
type Point = { x: number; y: number; on: boolean };
type Glyph = { code: number; advance: number; contours: Point[][] };
type Face = { id: FaceId; unitsPerEm: number; ascent: number; descent: number; glyphs: Glyph[] };

const BRAND_LETTERS = [0x47, 0x65];

export const PINS: FontPin[] = [
	{
		id: "regular",
		flag: "roboto-regular",
		name: "Roboto-Regular.ttf",
		version: "2.138",
		source: "https://github.com/googlefonts/roboto/releases/download/v2.138/roboto-unhinted.zip",
		sha256: "f3edb8058e523f5612bfd99d0745e661568ad85e1b6217bc62f786fabae624c6",
		glyphs: null,
	},
	{
		id: "bold",
		flag: "roboto-bold",
		name: "Roboto-Bold.ttf",
		version: "2.138",
		source: "https://github.com/googlefonts/roboto/releases/download/v2.138/roboto-unhinted.zip",
		sha256: "2ca2b3bfc2c2d43fa8f2b7227982d735fd537ecf113a4c56cc2d292bcc3106c8",
		glyphs: null,
	},
	{
		id: "light",
		flag: "roboto-light",
		name: "Roboto-Light.ttf",
		version: "2.138",
		source: "https://github.com/googlefonts/roboto/releases/download/v2.138/roboto-unhinted.zip",
		sha256: "a08729d794801eaa158c53b1558f4cc351c3b1791eb3d22faf7058b2b7df9c8c",
		glyphs: BRAND_LETTERS,
	},
	{
		id: "mono",
		flag: "roboto-mono",
		name: "RobotoMono-Regular.ttf",
		version: "3.001",
		source: "https://raw.githubusercontent.com/googlefonts/RobotoMono/v3.001/fonts/ttf/RobotoMono-Regular.ttf",
		sha256: "af0bff7599c3df3831755c16e39b3c496df74b8c8d8a1161b14dc8461be17cb4",
		glyphs: null,
	},
];

export function codePoints(): number[] {
	const out: number[] = [];
	for (let c = 0x20; c <= 0x7e; c++) out.push(c);
	for (let c = 0xa0; c <= 0xff; c++) out.push(c);
	out.push(0x2026);
	return out;
}

class Reader {
	constructor(readonly view: DataView) {}
	u16(at: number) {
		return this.view.getUint16(at);
	}
	i16(at: number) {
		return this.view.getInt16(at);
	}
	u32(at: number) {
		return this.view.getUint32(at);
	}
}

function tables(r: Reader): Map<string, number> {
	const count = r.u16(4);
	const map = new Map<string, number>();
	for (let i = 0; i < count; i++) {
		const at = 12 + i * 16;
		const tag = String.fromCharCode(r.view.getUint8(at), r.view.getUint8(at + 1), r.view.getUint8(at + 2), r.view.getUint8(at + 3));
		map.set(tag, r.u32(at + 8));
	}
	return map;
}

function cmap(r: Reader, base: number): Map<number, number> {
	const count = r.u16(base + 2);
	let sub = -1;
	for (let i = 0; i < count; i++) {
		const at = base + 4 + i * 8;
		if (r.u16(at) === 3 && r.u16(at + 2) === 1) sub = base + r.u32(at + 4);
	}
	if (sub < 0 || r.u16(sub) !== 4) throw new Error("font has no format 4 cmap for platform 3 encoding 1");
	const segX2 = r.u16(sub + 6);
	const ends = sub + 14;
	const starts = ends + segX2 + 2;
	const deltas = starts + segX2;
	const offsets = deltas + segX2;
	const map = new Map<number, number>();
	for (let s = 0; s < segX2 / 2; s++) {
		const end = r.u16(ends + s * 2);
		const start = r.u16(starts + s * 2);
		const delta = r.i16(deltas + s * 2);
		const rangeOffset = r.u16(offsets + s * 2);
		for (let c = start; c <= end && c !== 0xffff; c++) {
			let glyph: number;
			if (rangeOffset === 0) glyph = (c + delta) & 0xffff;
			else {
				const at = offsets + s * 2 + rangeOffset + (c - start) * 2;
				const g = r.u16(at);
				glyph = g === 0 ? 0 : (g + delta) & 0xffff;
			}
			map.set(c, glyph);
		}
	}
	return map;
}

function readFace(pin: FontPin, bytes: Uint8Array): Face {
	const r = new Reader(new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength));
	const t = tables(r);
	const need = (tag: string) => {
		const at = t.get(tag);
		if (at === undefined) throw new Error(`${pin.name}: missing ${tag} table`);
		return at;
	};
	const head = need("head");
	const unitsPerEm = r.u16(head + 18);
	const longLoca = r.i16(head + 50) === 1;
	const hhea = need("hhea");
	const ascent = r.i16(hhea + 4);
	const descent = r.i16(hhea + 6);
	const hMetrics = r.u16(hhea + 34);
	const glyf = need("glyf");
	const loca = need("loca");
	const hmtx = need("hmtx");
	const map = cmap(r, need("cmap"));

	const glyphOffset = (g: number) => (longLoca ? r.u32(loca + g * 4) : r.u16(loca + g * 2) * 2);
	const advance = (g: number) => r.u16(hmtx + Math.min(g, hMetrics - 1) * 4);

	const outline = (g: number, depth: number): Point[][] => {
		if (depth > 6) throw new Error("composite glyph nests too deep");
		const start = glyphOffset(g);
		const end = glyphOffset(g + 1);
		if (start === end) return [];
		const at = glyf + start;
		const contourCount = r.i16(at);
		if (contourCount >= 0) return simple(at, contourCount);
		return composite(at, depth);
	};

	const simple = (at: number, contourCount: number): Point[][] => {
		const ends: number[] = [];
		for (let i = 0; i < contourCount; i++) ends.push(r.u16(at + 10 + i * 2));
		const pointCount = contourCount === 0 ? 0 : ends[contourCount - 1] + 1;
		const instr = r.u16(at + 10 + contourCount * 2);
		let p = at + 12 + contourCount * 2 + instr;
		const flags: number[] = [];
		while (flags.length < pointCount) {
			const f = r.view.getUint8(p++);
			flags.push(f);
			if (f & 8) {
				let repeat = r.view.getUint8(p++);
				while (repeat-- > 0) flags.push(f);
			}
		}
		const xs: number[] = [];
		let x = 0;
		for (const f of flags) {
			if (f & 2) {
				const d = r.view.getUint8(p++);
				x += f & 16 ? d : -d;
			} else if (!(f & 16)) {
				x += r.i16(p);
				p += 2;
			}
			xs.push(x);
		}
		const ys: number[] = [];
		let y = 0;
		for (const f of flags) {
			if (f & 4) {
				const d = r.view.getUint8(p++);
				y += f & 32 ? d : -d;
			} else if (!(f & 32)) {
				y += r.i16(p);
				p += 2;
			}
			ys.push(y);
		}
		const contours: Point[][] = [];
		let first = 0;
		for (const last of ends) {
			const contour: Point[] = [];
			for (let i = first; i <= last; i++) contour.push({ x: xs[i], y: ys[i], on: (flags[i] & 1) === 1 });
			contours.push(contour);
			first = last + 1;
		}
		return contours;
	};

	const composite = (at: number, depth: number): Point[][] => {
		const out: Point[][] = [];
		let p = at + 10;
		let more = true;
		while (more) {
			const flags = r.u16(p);
			const index = r.u16(p + 2);
			p += 4;
			let dx: number;
			let dy: number;
			if (flags & 1) {
				dx = r.i16(p);
				dy = r.i16(p + 2);
				p += 4;
			} else {
				dx = r.view.getInt8(p);
				dy = r.view.getInt8(p + 1);
				p += 2;
			}
			if (!(flags & 2)) throw new Error("composite glyph with point matching is not supported");
			let a = 1;
			let b = 0;
			let c = 0;
			let d = 1;
			const f2 = (o: number) => r.i16(p + o) / 16384;
			if (flags & 8) {
				a = d = f2(0);
				p += 2;
			} else if (flags & 0x40) {
				a = f2(0);
				d = f2(2);
				p += 4;
			} else if (flags & 0x80) {
				a = f2(0);
				b = f2(2);
				c = f2(4);
				d = f2(6);
				p += 8;
			}
			for (const contour of outline(index, depth + 1)) {
				out.push(contour.map((pt) => ({ x: Math.round(a * pt.x + c * pt.y + dx), y: Math.round(b * pt.x + d * pt.y + dy), on: pt.on })));
			}
			more = (flags & 0x20) !== 0;
		}
		return out;
	};

	const wanted = pin.glyphs ?? codePoints();
	const glyphs: Glyph[] = [];
	for (const code of wanted) {
		const g = map.get(code);
		if (g === undefined || (g === 0 && code !== 0x20)) continue;
		glyphs.push({ code, advance: advance(g), contours: outline(g, 0) });
	}
	return { id: pin.id, unitsPerEm, ascent, descent, glyphs };
}

class Out {
	private chunks: number[] = [];
	u8(v: number) {
		this.chunks.push(v & 0xff);
	}
	u16(v: number) {
		this.u8(v);
		this.u8(v >> 8);
	}
	i16(v: number) {
		this.u16(v & 0xffff);
	}
	varint(v: number) {
		let n = v >>> 0;
		while (n >= 0x80) {
			this.u8((n & 0x7f) | 0x80);
			n >>>= 7;
		}
		this.u8(n);
	}
	zigzag(v: number) {
		this.varint(((v << 1) ^ (v >> 31)) >>> 0);
	}
	bytes() {
		return Uint8Array.from(this.chunks);
	}
}

export function encode(faces: Face[], pack: boolean): Uint8Array {
	const out = new Out();
	out.u8(0x44);
	out.u8(0x47);
	out.u8(0x47);
	out.u8(pack ? 2 : 1);
	out.u8(faces.length);
	const faceCode: Record<FaceId, number> = { regular: 0, bold: 1, mono: 2, light: 3 };
	for (const face of faces) {
		out.u8(faceCode[face.id]);
		out.u16(face.unitsPerEm);
		out.i16(face.ascent);
		out.i16(face.descent);
		out.u16(face.glyphs.length);
		for (const glyph of face.glyphs) {
			out.u16(glyph.code);
			out.u16(glyph.advance);
			out.u8(glyph.contours.length);
			for (const contour of glyph.contours) {
				if (pack) {
					out.varint(contour.length);
					let px = 0;
					let py = 0;
					for (const pt of contour) {
						out.zigzag(pt.x - px);
						out.zigzag(pt.y - py);
						out.u8(pt.on ? 1 : 0);
						px = pt.x;
						py = pt.y;
					}
				} else {
					out.u16(contour.length);
					for (const pt of contour) {
						out.i16(pt.x);
						out.i16(pt.y);
						out.u8(pt.on ? 1 : 0);
					}
				}
			}
		}
	}
	return out.bytes();
}

export function packOnCurveBits(faces: Face[]): Uint8Array {
	const out = new Out();
	out.u8(0x44);
	out.u8(0x47);
	out.u8(0x47);
	out.u8(3);
	out.u8(faces.length);
	const faceCode: Record<FaceId, number> = { regular: 0, bold: 1, mono: 2, light: 3 };
	for (const face of faces) {
		out.u8(faceCode[face.id]);
		out.u16(face.unitsPerEm);
		out.i16(face.ascent);
		out.i16(face.descent);
		out.u16(face.glyphs.length);
		for (const glyph of face.glyphs) {
			out.u16(glyph.code);
			out.varint(glyph.advance);
			out.u8(glyph.contours.length);
			for (const contour of glyph.contours) {
				out.varint(contour.length);
				let px = 0;
				let py = 0;
				for (const pt of contour) {
					out.varint((((pt.x - px) << 1) ^ ((pt.x - px) >> 31)) * 2 + (pt.on ? 1 : 0));
					out.zigzag(pt.y - py);
					px = pt.x;
					py = pt.y;
				}
			}
		}
	}
	return out.bytes();
}

if (import.meta.main) {
	const { values } = parseArgs({
		options: {
			"roboto-regular": { type: "string" },
			"roboto-bold": { type: "string" },
			"roboto-light": { type: "string" },
			"roboto-mono": { type: "string" },
			out: { type: "string" },
		},
	});
	if (!values.out) {
		console.error("usage: tray-glyphs.ts --roboto-regular F --roboto-bold F --roboto-light F --roboto-mono F --out GlyphData.bin");
		process.exit(2);
	}
	const faces: Face[] = [];
	for (const pin of PINS) {
		const path = values[pin.flag as keyof typeof values] as string | undefined;
		if (!path) {
			console.error(`missing --${pin.flag} (${pin.name} ${pin.version}, ${pin.source})`);
			process.exit(2);
		}
		const bytes = readFileSync(path);
		const sha = createHash("sha256").update(bytes).digest("hex");
		if (sha !== pin.sha256) {
			console.error(`${pin.name}: sha256 ${sha} does not match the pin ${pin.sha256}`);
			process.exit(1);
		}
		faces.push(readFace(pin, new Uint8Array(bytes)));
	}
	const plain = encode(faces, false);
	const delta = packOnCurveBits(faces);
	const chosen = plain.length <= 90000 ? plain : delta;
	mkdirSync(dirname(values.out), { recursive: true });
	writeFileSync(values.out, chosen);
	console.log(`plain ${plain.length} delta-varint ${delta.length} wrote ${chosen.length} (${chosen === plain ? "plain" : "delta-varint"})`);
}
