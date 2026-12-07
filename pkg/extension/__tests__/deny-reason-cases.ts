export const DENY_REASON_CASES = [
	{ name: "no reason", reason: undefined, suffix: "" },
	{ name: "a quoted reason", reason: "wrong site", suffix: ' Reason from the user: "wrong site"' },
	{ name: "an escaped reason", reason: "a‮b", suffix: ' Reason from the user: "a\\u202eb"' },
	{ name: "a clipped reason", reason: "x".repeat(400), suffix: ` Reason from the user: "${"x".repeat(300)}"` },
] as const;

export const withDenyReason = (reason: string | undefined) => (reason === undefined ? {} : { denyReason: reason });
