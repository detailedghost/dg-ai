import { describe, expect, test } from "bun:test";
import { commitLease, LEASE_MS, leaseHeld, type LeaseState, openLease, releaseLease } from "../../../src/pw/core/lease";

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
