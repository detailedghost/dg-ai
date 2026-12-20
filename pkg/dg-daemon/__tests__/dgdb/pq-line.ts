import { bech32 } from "@scure/base";

export const hexToBytes = (hex: string): Uint8Array => Uint8Array.from(Buffer.from(hex, "hex"));
export const bytesToHex = (bytes: Uint8Array): string => Buffer.from(bytes).toString("hex");

export function pqIdentityLine(seed: Uint8Array): string {
	return bech32.encodeFromBytes("age-secret-key-pq-", seed).toUpperCase();
}

export function withBadChecksum(line: string): string {
	const last = line.at(-1);
	return line.slice(0, -1) + (last === "Q" ? "P" : "Q");
}
