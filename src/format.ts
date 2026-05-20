import type { GoalState, GoalEventKind } from "./types";

export function formatTokens(value: number): string {
  if (value >= 1_000_000) return `${Math.round(value / 100_000) / 10}M`;
  if (value >= 1_000) return `${Math.round(value / 100) / 10}K`;
  return String(value);
}

export function formatElapsed(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h > 0) return `${h}h ${m}m ${s}s`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

export function truncateObjective(objective: string, max = 96): string {
  const singleLine = objective.replace(/\s+/g, " ").trim();
  return singleLine.length > max ? `${singleLine.slice(0, max - 1)}…` : singleLine;
}

export function parseTokenBudget(input: string): { objective: string; tokenBudget: number | null; error?: string } {
  const match = input.match(/(?:^|\s)--tokens(?:=|\s+)([0-9]+(?:\.[0-9]+)?\s*[kKmM]?)(?:\s|$)/);
  if (!match) return { objective: input.trim(), tokenBudget: null };

  const raw = match[1].replace(/\s+/g, "");
  const suffix = raw.slice(-1).toLowerCase();
  const numeric = suffix === "k" || suffix === "m" ? raw.slice(0, -1) : raw;
  const value = Number(numeric);
  if (!Number.isFinite(value) || value <= 0) {
    return { objective: input.trim(), tokenBudget: null, error: "Token budget must be positive." };
  }
  const multiplier = suffix === "m" ? 1_000_000 : suffix === "k" ? 1_000 : 1;
  const tokenBudget = Math.round(value * multiplier);
  const before = input.slice(0, match.index).trimEnd();
  const after = input.slice((match.index ?? 0) + match[0].length).trimStart();
  const objective = (before + " " + after).trim();
  return { objective, tokenBudget };
}

export function goalUsage(state: { tokenBudget: number | null; tokensUsed: number; timeUsedSeconds: number }): string {
  if (state.tokenBudget != null) return `${formatTokens(state.tokensUsed)} / ${formatTokens(state.tokenBudget)} tokens`;
  return formatElapsed(state.timeUsedSeconds);
}

export function statusLine(state: GoalState | null): string {
  if (!state) return "";
  const budget = state.tokenBudget
    ? ` (${formatTokens(state.tokensUsed)} / ${formatTokens(state.tokenBudget)})`
    : ` (${formatElapsed(state.timeUsedSeconds)})`;
  switch (state.status) {
    case "active":
      return `Pursuing goal${budget}`;
    case "paused":
      return "Goal paused (/goal resume)";
    case "budget_limited":
      return state.tokenBudget ? `Goal unmet${budget}` : "Goal abandoned";
    case "complete":
      return `Goal achieved${budget}`;
  }
}

export function goalEventStatus(kind: GoalEventKind): string {
  const labels: Record<GoalEventKind, string> = {
    active: "active",
    continuation: "continuing",
    paused: "paused",
    resumed: "resumed",
    cleared: "cleared",
    budget_limited: "budget reached",
    complete: "achieved",
  };
  return labels[kind];
}

export function goalEventLabel(kind: GoalEventKind): string {
  switch (kind) {
    case "active":
      return "⚑ Goal active";
    case "continuation":
      return "⟳ Goal continuing";
    case "paused":
      return "⏸ Goal paused";
    case "resumed":
      return "▶ Goal resumed";
    case "cleared":
      return "✕ Goal cleared";
    case "budget_limited":
      return "💰 Goal budget reached";
    case "complete":
      return "✓ Goal achieved";
  }
}
