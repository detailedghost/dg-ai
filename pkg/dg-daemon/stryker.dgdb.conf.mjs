/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
const config = {
	appendPlugins: ["@hughescr/stryker-bun-runner"],
	testRunner: "bun",
	coverageAnalysis: "perTest",
	inPlace: true,
	concurrency: 2,
	mutate: [
		"src/dgdb/age.ts",
		"src/dgdb/backup.ts",
		"src/dgdb/db.ts",
		"src/dgdb/dek.ts",
		"src/dgdb/identity.ts",
		"!src/dgdb/index.ts",
	],
	testFiles: [
		"__tests__/dgdb/age.spec.ts",
		"__tests__/dgdb/backup.spec.ts",
		"__tests__/dgdb/db.spec.ts",
		"__tests__/dgdb/dek.spec.ts",
		"__tests__/dgdb/edges.spec.ts",
		"__tests__/dgdb/identity.spec.ts",
		"__tests__/dgdb/review-fixes.spec.ts",
		"__tests__/dgdb/review2.spec.ts",
		"__tests__/dgdb/mutation-coverage.spec.ts",
	],
	bun: { timeout: 60_000 },
	reporters: ["clear-text", "json"],
	jsonReporter: { fileName: "reports/dgdb-mutation.json" },
	thresholds: { high: 90, low: 80, break: null },
	tempDirName: ".stryker-tmp",
};

export default config;
