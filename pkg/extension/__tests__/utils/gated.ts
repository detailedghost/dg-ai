import { createPhiGate, type PhiGate } from "@/lib/background/phi-gate";

/** Gives each call of a verb handler a new PHI gate, as the pw --ext handler does. */
export const gated =
	<R, C extends { gate: PhiGate }, T>(handler: (request: R, context: C) => Promise<T>, hides: (url: string) => Promise<boolean> = async () => false) =>
	(request: R, context: Omit<C, "gate">): Promise<T> =>
		handler(request, { ...context, gate: createPhiGate((url) => hides(url as string)) } as C);
