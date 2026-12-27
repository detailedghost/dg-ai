import { CHAT_DEFAULT_PORT, CHAT_PORT_FALLBACK_COUNT } from "@dg/common";

/**
 * The extension probes the standard daemon port range and pairs with the first
 * daemon that answers, so a spec that loads it must not run beside a real one.
 */
export async function daemonRangeIsClear(): Promise<boolean> {
	for (let i = 0; i <= CHAT_PORT_FALLBACK_COUNT; i++) {
		try {
			const res = await fetch(
				`http://127.0.0.1:${CHAT_DEFAULT_PORT + i}/health`,
				{
					headers: { Host: `127.0.0.1:${CHAT_DEFAULT_PORT + i}` },
					signal: AbortSignal.timeout(500),
				},
			);
			if (res.ok) return false;
		} catch {}
	}
	return true;
}
