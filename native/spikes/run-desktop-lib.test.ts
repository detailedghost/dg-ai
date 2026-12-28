import { describe, expect, test } from "bun:test";
import {
	activateKind,
	changedBox,
	cpuLine,
	halfSpeed,
	judgeSize,
	loadTooHigh,
	movedWindows,
	newOutputName,
	noiseMask,
	panelAnchor,
	parsePortalValue,
	parsePpm,
	pickAlpha,
	reddishBox,
	rightEdgeRun,
	surroundColor,
	stillOverBudget,
	type CpuRun,
	type Ppm,
} from "./run-desktop-lib";

const run = (rate: number, tray: number, bar: number, compositor: number, size = 64): CpuRun => ({ size, rate, tray, bar, compositor, barPid: 1, compositorPid: 2 });

function image(width: number, height: number, fill: [number, number, number]): Ppm {
	const data = new Uint8Array(width * height * 3);
	for (let i = 0; i < width * height; i++) data.set(fill, i * 3);
	return { width, height, data };
}

describe("CPU ladder", () => {
	test("judgeSize_MovingRunsInsideBothBudgets_PassesFullSpeed", () => {
		const verdict = judgeSize(run(0, 0.05, 1, 1), run(8, 0.4, 1.5, 1.4), run(4, 0.2, 1.1, 1.1), run(0, 0.05, 1.1, 1));
		expect(verdict.passesFull).toBe(true);
	});

	test("judgeSize_BarCostOverTheBudget_FailsRunning", () => {
		const verdict = judgeSize(run(0, 0.05, 1, 1), run(8, 0.4, 3, 2), run(4, 0.2, 1.1, 1.1), run(0, 0.05, 1, 1));
		expect(verdict.running8).toBe(false);
		expect(verdict.on4).toBe(true);
		expect(verdict.passesFull).toBe(false);
	});

	test("judgeSize_CostUsesTheLargerOfTheTwoStillRuns", () => {
		const verdict = judgeSize(run(0, 0.05, 1, 1), run(8, 0.4, 2, 1.9), run(4, 0.2, 1, 1), run(0, 0.05, 2, 2));
		expect(verdict.running8).toBe(true);
	});

	test("stillOverBudget_TrayAboveOneTenth_IsTrue", () => {
		expect(stillOverBudget(run(0, 0.2, 0, 0))).toBe(true);
		expect(stillOverBudget(run(0, 0.1, 0, 0))).toBe(false);
	});

	test("halfSpeed_RunningOverBudgetAtFour_GivesZero", () => {
		const half = halfSpeed(run(0, 0.05, 1, 1, 32), run(4, 0.7, 1, 1, 32), run(2, 0.1, 1, 1, 32), run(0, 0.05, 1, 1, 32));
		expect(half).toEqual({ rateRunning: 0, rateOn: 2 });
	});

	test("cpuLine_FormatsOneDecimalAndPids", () => {
		expect(cpuLine(run(8, 0.449, 1.04, 2))).toBe("CPU: size 64, rate 8, tray 0.4, bar 1.0, compositor 2.0, bar pid 1, compositor pid 2");
	});
});

describe("pixel analysis", () => {
	test("parsePpm_BinaryHeader_ReadsSizeAndData", () => {
		const header = new TextEncoder().encode("P6\n2 1\n255\n");
		const bytes = new Uint8Array(header.length + 6);
		bytes.set(header);
		bytes.set([1, 2, 3, 4, 5, 6], header.length);
		const ppm = parsePpm(bytes);
		expect([ppm.width, ppm.height]).toEqual([2, 1]);
		expect([...ppm.data]).toEqual([1, 2, 3, 4, 5, 6]);
	});

	test("changedBox_IgnoresMaskedNoise_AndFindsTheIcon", () => {
		const a = image(20, 5, [10, 10, 10]);
		const b = image(20, 5, [10, 10, 10]);
		const noisy = image(20, 5, [10, 10, 10]);
		noisy.data.set([200, 200, 200], 0);
		for (let x = 10; x < 14; x++) for (let y = 1; y < 4; y++) b.data.set([200, 0, 0], (y * 20 + x) * 3);
		const mask = noiseMask(a, noisy);
		const box = changedBox(a, b, mask);
		expect(box).toMatchObject({ x0: 10, x1: 13, y0: 1, y1: 3 });
	});

	test("pickAlpha_StraightLooksRight_ReturnsStraight", () => {
		const bg = { r: 20, g: 20, b: 40 };
		expect(pickAlpha({ r: 137, g: 10, b: 20 }, { r: 74, g: 10, b: 20 }, bg)).toBe("straight");
		expect(pickAlpha({ r: 255, g: 10, b: 20 }, { r: 137, g: 10, b: 20 }, bg)).toBe("premultiplied");
		expect(pickAlpha({ r: 137, g: 10, b: 20 }, { r: 137, g: 10, b: 20 }, bg)).toBe("unclear");
	});

	test("reddishBox_NewRedSquare_IsFoundWithItsSurround", () => {
		const before = image(30, 10, [20, 20, 40]);
		const after = image(30, 10, [20, 20, 40]);
		for (let x = 10; x < 16; x++) for (let y = 2; y < 8; y++) after.data.set([140, 10, 20], (y * 30 + x) * 3);
		const box = reddishBox(before, after);
		expect(box).toMatchObject({ x0: 10, x1: 15, y0: 2, y1: 7 });
		expect(surroundColor(after, box!)).toEqual({ r: 20, g: 20, b: 40 });
	});

	test("rightEdgeRun_BorderOfFourPixels_ReturnsFour", () => {
		const img = image(10, 1, [27, 27, 31]);
		for (let x = 6; x < 10; x++) img.data.set([232, 232, 232], x * 3);
		expect(rightEdgeRun(img, 0, { r: 232, g: 232, b: 232 })).toBe(4);
	});
});

describe("desktop facts", () => {
	test("activateKind_AllZero_IsZero", () => {
		expect(activateKind([[0, 0], [0, 0]], [{ x: 0, y: 0, width: 1920, height: 1200 }], 1800)).toBe("zero");
	});

	test("panelAnchor_ZeroCoordinates_IsCorner", () => {
		expect(panelAnchor("zero", null)).toBe("corner");
		expect(panelAnchor("global", 24)).toBe("hint");
		expect(panelAnchor("global", 25)).toBe("corner");
	});

	test("loadTooHigh_AboveTwo_IsTrue", () => {
		expect(loadTooHigh("2.01 1.00 1.00 1/100 5")).toBe(true);
		expect(loadTooHigh("2.00 9.00 9.00 1/100 5")).toBe(false);
	});

	test("movedWindows_WorkspaceChanged_IsListed", () => {
		const w = { address: "0x1", workspace: 1, monitor: 0, at: [0, 0] as [number, number], size: [1, 1] as [number, number], fullscreen: 0, floating: false };
		expect(movedWindows([w], [{ ...w, workspace: 2 }])).toHaveLength(1);
		expect(movedWindows([w], [w])).toHaveLength(0);
	});

	test("newOutputName_OneNewName_IsReturned", () => {
		expect(newOutputName(["eDP-1"], ["eDP-1", "HEADLESS-2"])).toBe("HEADLESS-2");
		expect(newOutputName(["eDP-1"], ["eDP-1"])).toBeNull();
	});

	test("parsePortalValue_ColorSchemeReply_ReturnsTheNumber", () => {
		expect(parsePortalValue("v v u 1\n")).toBe("1");
		expect(parsePortalValue("")).toBeNull();
	});
});
