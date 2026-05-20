import type { GoalEventKind } from "./types";
import type { GoalState } from "./types";
import { goalEventLabel, statusLine, goalUsage, parseTokenBudget } from "./format";

export type CommandParseResult = {
  command: "set" | "status" | "pause" | "resume" | "clear" | "statusbar";
  statusBarValue?: "on" | "off" | "toggle";
  objective?: string;
  tokenBudget?: number | null;
  error?: string;
};

export function parseGoalCommand(input: string): CommandParseResult {
  const trimmed = input.trim();

  if (!trimmed || trimmed === "status") {
    return { command: "status" };
  }

  if (trimmed === "clear") {
    return { command: "clear" };
  }

  if (trimmed === "pause") {
    return { command: "pause" };
  }

  if (trimmed === "resume") {
    return { command: "resume" };
  }

  if (trimmed === "statusbar" || trimmed === "statusbar toggle") {
    return { command: "statusbar", statusBarValue: "toggle" };
  }

  const statusbarMatch = trimmed.match(/^statusbar\s+(on|off)$/i);
  if (statusbarMatch) {
    return { command: "statusbar", statusBarValue: statusbarMatch[1].toLowerCase() as "on" | "off" };
  }

  // Parse as set command with optional --tokens flag
  const parsed = parseTokenBudget(trimmed);
  if (parsed.error) {
    return { command: "set", error: parsed.error };
  }
  if (!parsed.objective) {
    return { command: "set", error: "Usage: /goal [--tokens 50k] <objective>" };
  }
  return { command: "set", objective: parsed.objective, tokenBudget: parsed.tokenBudget };
}

export function formatGoalResponse(kind: GoalEventKind, state: GoalState): string {
  let msg = `${goalEventLabel(kind)}`;
  if (state) {
    msg += `\nObjective: ${state.objective}`;
    msg += `\nUsage: ${goalUsage(state)}`;
  }
  return msg;
}

export function formatStatusResponse(state: GoalState | null, statusBarEnabled: boolean): string {
  if (!state) {
    return "No active goal. Usage: /goal [--tokens 50k] <objective>";
  }
  let msg = statusLine(state);
  msg += `\nObjective: ${state.objective}`;
  msg += `\nStatus bar: ${statusBarEnabled ? "on" : "off"}`;
  return msg;
}
