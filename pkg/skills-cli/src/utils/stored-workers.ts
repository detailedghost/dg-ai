import { phiHostListed } from "@dg/common";
import type { BrowserContext } from "playwright-core";

const WORKER_MS = 3_000;

type Registration = { registrationId: string; scopeURL: string; isDeleted: boolean };

export const WORKER_ERROR =
	"dg could not remove a service worker that this browser profile stored for a site in [pw] phi_sites. It can show a page of that site with no request, so the browser does not start. Next: use another --profile.";

/** Removes the service workers that a profile stored for a listed site, because a worker answers with no name lookup. The workers of other sites stay. The first event of the browser names each stored worker. */
export async function forgetListedWorkers(context: BrowserContext, sites: readonly string[]): Promise<void> {
	if (sites.length === 0) return;
	const page = context.pages()[0] ?? (await context.newPage());
	const session = await context.newCDPSession(page);
	const listed = new Set<string>();
	const done = Promise.withResolvers<void>();
	const remove = async (scopeURL: string): Promise<void> => void (await session.send("ServiceWorker.unregister", { scopeURL }));
	session.on("ServiceWorker.workerRegistrationUpdated", ({ registrations }: { registrations: Registration[] }) => {
		for (const { registrationId, scopeURL, isDeleted } of registrations) {
			if (isDeleted) listed.delete(registrationId);
			else if (!listed.has(registrationId) && phiHostListed(new URL(scopeURL).hostname, sites)) {
				listed.add(registrationId);
				remove(scopeURL).catch(done.reject);
			}
		}
		if (listed.size === 0) done.resolve();
	});
	const timer = setTimeout(() => done.reject(new Error("too slow")), WORKER_MS);
	try {
		await Promise.all([session.send("ServiceWorker.enable"), done.promise]);
	} catch {
		throw new Error(WORKER_ERROR);
	} finally {
		clearTimeout(timer);
		await session.detach().catch(() => undefined);
	}
}
