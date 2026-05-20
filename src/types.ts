export type GoalStatus = "active" | "paused" | "budget_limited" | "complete";

export type GoalState = {
  version: 1;
  id: string;
  objective: string;
  status: GoalStatus;
  tokenBudget: number | null;
  tokensUsed: number;
  timeUsedSeconds: number;
  createdAt: number;
  updatedAt: number;
};

export type GoalEventKind =
  | "active"
  | "continuation"
  | "paused"
  | "resumed"
  | "cleared"
  | "budget_limited"
  | "complete";

export type GoalPersistence = {
  goal: GoalState | null;
  statusBarEnabled: boolean;
};
