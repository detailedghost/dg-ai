import { describe, expect, test } from "bun:test";
import { commitLease, initialLease, LEASE_MS, leaseHeld, leaseRefuses, type LeaseState, openLease, releaseLease, renewLease } from "../../../src/pw/core/lease";

describe("lease of a switch", () => {
	test("holds from the open until the end of its term and not after", () => {
		const state: LeaseState = {};
		expect(leaseHeld(state, 0)).toBe(false);
		openLease(state, 1_000);
		expect(leaseHeld(state, 1_000 + LEASE_MS)).toBe(true);
		expect(leaseHeld(state, 1_001 + LEASE_MS)).toBe(false);
	});

	test("two leases are two values", () => {
		const one = openLease({});
		expect(openLease({})).not.toBe(one);
	});

	test("commit holds the session for a new term and refuses a wrong or late lease", () => {
		const state: LeaseState = {};
		const lease = openLease(state, 0);
		expect(commitLease(state, "other", 10)).toBe(false);
		expect(commitLease(state, lease, LEASE_MS + 1)).toBe(false);
		expect(commitLease(state, lease, 20_000)).toBe(true);
		expect(leaseHeld(state, 20_000 + LEASE_MS)).toBe(true);
	});

	test("a commit after a newer lease replaced the first one is refused", () => {
		const state: LeaseState = {};
		const first = openLease(state, 0);
		openLease(state, LEASE_MS + 5);
		expect(commitLease(state, first, LEASE_MS + 6)).toBe(false);
	});

	test("release clears only the lease that it names", () => {
		const state: LeaseState = {};
		const lease = openLease(state, 0);
		releaseLease(state, "other");
		expect(leaseHeld(state, 1)).toBe(true);
		releaseLease(state, lease);
		expect(leaseHeld(state, 1)).toBe(false);
	});
});

describe("lease and the request that carries it", () => {
	test("refuses a request with no lease or another lease while the lease is held, and lets the lease holder through", () => {
		const state: LeaseState = {};
		const lease = openLease(state, 0);
		expect(leaseRefuses(state, undefined, 1)).toBe(true);
		expect(leaseRefuses(state, "other", 1)).toBe(true);
		expect(leaseRefuses(state, lease, 1)).toBe(false);
		expect(leaseRefuses(state, undefined, LEASE_MS + 1)).toBe(false);
		expect(leaseRefuses({}, undefined, 1)).toBe(false);
	});

	test("a session that starts with a lease holds it for one term", () => {
		expect(initialLease(undefined, 0)).toEqual({});
		const state = initialLease("L1", 5);
		expect(state.leaving).toEqual({ lease: "L1", until: 5 + LEASE_MS });
	});
});

describe("lease with a stale request", () => {
	test("refuses a request that carries a lease that ended or never was the lease of the session", () => {
		const state: LeaseState = {};
		const lease = openLease(state, 0);
		expect(leaseRefuses(state, lease, LEASE_MS + 1)).toBe(true);
		expect(leaseRefuses({}, lease, 1)).toBe(true);
		expect(leaseRefuses(state, lease, 1)).toBe(false);
	});

	test("renew gives the lease a new term, for the holder only", () => {
		const state: LeaseState = {};
		const lease = openLease(state, 0);
		renewLease(state, "other", 10_000);
		expect(leaseHeld(state, LEASE_MS + 1)).toBe(false);
		renewLease(state, lease, 20_000);
		expect(leaseHeld(state, 20_000 + LEASE_MS)).toBe(true);
	});
});
