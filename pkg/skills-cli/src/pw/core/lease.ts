import { randomUUID } from "node:crypto";

export const LEASE_MS = 30_000;

export type LeaseState = { leaving?: { lease: string; until: number } };

export const leaseHeld = (state: LeaseState, now = Date.now()): boolean => state.leaving !== undefined && now <= state.leaving.until;

export function openLease(state: LeaseState, now = Date.now()): string {
	const lease = randomUUID();
	state.leaving = { lease, until: now + LEASE_MS };
	return lease;
}

export function commitLease(state: LeaseState, lease: string, now = Date.now()): boolean {
	if (state.leaving?.lease !== lease || now > state.leaving.until) return false;
	state.leaving.until = now + LEASE_MS;
	return true;
}

export function releaseLease(state: LeaseState, lease: string): void {
	if (state.leaving?.lease === lease) delete state.leaving;
}

export const leaseRefuses = (state: LeaseState, requestLease: string | undefined, now = Date.now()): boolean =>
	requestLease === undefined ? leaseHeld(state, now) : !(leaseHeld(state, now) && state.leaving?.lease === requestLease);

export function renewLease(state: LeaseState, lease: string, now = Date.now()): void {
	if (state.leaving?.lease === lease) state.leaving.until = now + LEASE_MS;
}

export const initialLease = (lease: string | undefined, now = Date.now()): LeaseState =>
	lease === undefined ? {} : { leaving: { lease, until: now + LEASE_MS } };
