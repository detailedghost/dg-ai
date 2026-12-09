import { CLI_PATH } from "../doctor/probes";
import { type ChecklistItem, type ChecklistModel, isEmptyModel, ownerFor } from "./model";
import { toAscii } from "./render-plain";

export const DONE_DISPLAY_CAP = 10;

const LONG_HEADER = "ORDER\tOWNER\tSTATUS\tWORK\tDETAIL\tPR/MR\tETA";

function tsvField(value: string): string {
	return toAscii(value.replace(/[\t\r\n]+/g, " "));
}

export function countWaitingOnUser(model: ChecklistModel): number {
	return [...model.open, ...model.done].filter((item) => ownerFor(item.status) === "user").length;
}

function hiddenDoneLine(count: number): string[] {
	return count > 0 ? [`# ...and ${count} earlier done`] : [];
}

function row(item: ChecklistItem): string {
	const owner = ownerFor(item.status);
	const eta = owner === "agent" && item.status !== "done" && item.eta ? item.eta : "-";
	return [String(item.seq ?? "-"), owner ?? "-", item.status, tsvField(item.text), "-", "-", eta].join("\t");
}

export function renderLong(model: ChecklistModel): string {
	const lines = [LONG_HEADER];
	if (isEmptyModel(model)) {
		lines.push(`# No checklist yet. Add one with: ${CLI_PATH} stat add "<text>"`);
		return `${lines.join("\n")}\n`;
	}
	const hidden = Math.max(0, model.done.length - DONE_DISPLAY_CAP);
	lines.push(...hiddenDoneLine(hidden));
	for (const item of model.done.slice(hidden)) lines.push(row(item));
	for (const item of model.open) lines.push(row(item));
	const waiting = countWaitingOnUser(model);
	if (waiting > 0) {
		lines.push(`# Waiting on you: ${waiting} ${waiting === 1 ? "item" : "items"}. Run /dg:walk stat to walk them.`);
	}
	return `${lines.join("\n")}\n`;
}
