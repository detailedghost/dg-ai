import type { Driver, DriverReply } from "./driver";

let sent = false;

export function resetBuyGuard(): void {
	sent = false;
}

/** The only call that sends the buy click; a second call in one process throws. */
export async function sendBuyClick(driver: Driver, target: string): Promise<DriverReply> {
	if (sent) throw new Error("The buy click was already sent in this process.");
	sent = true;
	return driver.send("click", [target]);
}
