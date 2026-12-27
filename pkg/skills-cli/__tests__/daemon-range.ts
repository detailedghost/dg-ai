import { CHAT_DEFAULT_PORT, CHAT_PORT_FALLBACK_COUNT } from "@dg/common";

export async function portIsClear(port: number): Promise<boolean> {
	try {
		await fetch(`http://127.0.0.1:${port}/health`, {
			headers: { Host: `127.0.0.1:${port}` },
			redirect: "manual",
			signal: AbortSignal.timeout(3_000),
		});
		return false;
	} catch (error) {
		return (error as { code?: string }).code === "ConnectionRefused";
	}
}

/**
 * The extension probes the standard daemon port range and pairs with the first
 * daemon that answers, so a spec that loads it must not run beside a real one.
 */
export async function daemonRangeIsClear(): Promise<boolean> {
	const ports = Array.from(
		{ length: CHAT_PORT_FALLBACK_COUNT + 1 },
		(_, i) => CHAT_DEFAULT_PORT + i,
	);
	return (await Promise.all(ports.map(portIsClear))).every(Boolean);
}
