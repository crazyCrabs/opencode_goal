import { tool } from "@opencode-ai/plugin";
import type { GoalState, GoalEventKind } from "./types";
import { readState, writeStateSync, writeStateAsync, clearState, generateGoalId } from "./state";
import {
  continuationPrompt, budgetLimitPrompt, goalPausedPrompt, goalClearedPrompt, goalCompletePrompt,
} from "./prompt";
import { parseGoalCommand, formatGoalResponse } from "./command";
import { statusLine } from "./format";
import { tokenTotalFromStepTokens } from "./tracker";

const STEERING_NOOP = "[Goal command processed. No action needed. Continue your previous task.]";
const GOAL_SYNC_PREFIX = "[goal-sync:";

function replaceParts(output: { parts: any[] }, newParts: any[]) {
  output.parts.length = 0;
  output.parts.push(...newParts);
}

function parseGoalSync(text: string): { action: string; goal: GoalState | null } | null {
  if (!text.startsWith(GOAL_SYNC_PREFIX)) return null;
  const end = text.indexOf("]", GOAL_SYNC_PREFIX.length);
  if (end === -1) return null;
  try {
    const json = text.slice(GOAL_SYNC_PREFIX.length, end);
    return JSON.parse(json);
  } catch {
    return null;
  }
}

interface SessionState {
  goal: GoalState | null;
  statusBarEnabled: boolean;
  continuationPending: boolean;
  processedStepParts: Set<string>;
}

const sessions = new Map<string, SessionState>();
let directory: string = "";
let client: any = null;

function getSession(sessionID: string): SessionState {
  let s = sessions.get(sessionID);
  if (!s) {
    s = { goal: null, statusBarEnabled: true, continuationPending: false, processedStepParts: new Set() };
    sessions.set(sessionID, s);
  }
  return s;
}

function persistSync(sessionID: string, next: GoalState | null) {
  const sess = getSession(sessionID);
  sess.goal = next;
  writeStateSync(directory, { goal: next, statusBarEnabled: sess.statusBarEnabled }, sessionID);
}

function persistAsync(sessionID: string, next: GoalState | null) {
  const sess = getSession(sessionID);
  sess.goal = next;
  writeStateAsync(directory, { goal: next, statusBarEnabled: sess.statusBarEnabled }, sessionID);
}

async function injectPrompt(sessionID: string, text: string, noReply = false) {
  try {
    await client.session.promptAsync({
      path: { id: sessionID },
      body: { parts: [{ type: "text", text }], noReply },
      query: { directory },
    });
  } catch {
    // silent
  }
}

function showToast(message: string, variant: "info" | "success" | "warning" | "error" = "info") {
  try {
    client.tui.showToast({ query: { directory }, body: { message, variant, duration: 3000 } });
  } catch {
    // silent
  }
}

async function isSessionIdle(sessionID: string): Promise<boolean> {
  try {
    const result = await client.session.status({ query: { directory } });
    const status = result?.[sessionID];
    return status?.type === "idle";
  } catch {
    return true;
  }
}

function queueContinuation(sessionID: string, state: GoalState) {
  const sess = getSession(sessionID);
  if (sess.continuationPending || state.status !== "active") return;
  sess.continuationPending = true;
  queueMicrotask(() => {
    sess.continuationPending = false;
    if (!sess.goal || sess.goal.id !== state.id || sess.goal.status !== "active") return;
    injectPrompt(sessionID, continuationPrompt(sess.goal));
  });
}

export default async function GoalPlugin(input: any) {
  directory = input.directory || process.cwd();
  client = input.client;

  return {
    config: async (cfg: any) => {
      cfg.command = cfg.command || {};
      cfg.command["goal"] = {
        template: "$ARGUMENTS",
        description: "Set, view, pause, resume, clear, or configure a goal. Usage: /goal [--tokens 50k] <objective>",
      };
    },

    tool: {
      get_goal: tool({
        description: "Read the current active thread goal, if one exists.",
        args: {},
        async execute(_args: any, _context: any) {
          const sess = getSession(_context?.sessionID);
          return {
            output: JSON.stringify({ goal: sess.goal }, null, 2),
          };
        },
      }),
      update_goal: tool({
        description: "Mark the current thread goal complete. Only accepts status=complete.",
        args: {
          status: tool.schema.string().describe("Only complete is accepted."),
        },
        async execute(args: { status: string }, _context: any) {
          const sessionID = _context?.sessionID;
          if (!sessionID) return { output: "No session context." };
          const sess = getSession(sessionID);
          if (!sess.goal) {
            return { output: "No goal is set." };
          }
          if (args.status !== "complete") {
            return { output: "update_goal only accepts status=complete." };
          }
          const now = Date.now();
          const elapsed = Math.round((now - sess.goal.updatedAt) / 1000);
          const next: GoalState = {
            ...sess.goal,
            status: "complete",
            timeUsedSeconds: sess.goal.timeUsedSeconds + elapsed,
            updatedAt: now,
          };
          sess.processedStepParts.clear();
          persistSync(sessionID, next);
          injectPrompt(sessionID, goalCompletePrompt(next), true);
          const remainingTokens = next.tokenBudget == null ? null : Math.max(0, next.tokenBudget - next.tokensUsed);
          return {
            output: JSON.stringify({ goal: next, remainingTokens }, null, 2),
          };
        },
      }),
      set_goal: tool({
        description: "Set a new autonomous goal. Resets any existing goal.",
        args: {
          objective: tool.schema.string().describe("The goal objective to pursue"),
          tokenBudget: tool.schema.number().optional().describe("Optional token budget (e.g. 50000)"),
        },
        async execute(args: { objective: string; tokenBudget?: number }, _context: any) {
          const sessionID = _context?.sessionID;
          if (!sessionID) return { output: "No session context." };
          if (!args.objective) {
            return { output: "objective is required." };
          }
          const now = Date.now();
          const next: GoalState = {
            version: 1,
            id: generateGoalId(),
            objective: args.objective,
            status: "active",
            tokenBudget: args.tokenBudget ?? null,
            tokensUsed: 0,
            timeUsedSeconds: 0,
            createdAt: now,
            updatedAt: now,
          };
          persistSync(sessionID, next);
          return { output: JSON.stringify({ goal: next }, null, 2) };
        },
      }),
    },

    "tool.definition": async (input: { toolID: string }, output: any) => {
      if (input.toolID === "get_goal") {
        output.description = "Read the current active thread goal, if one exists.";
      }
      if (input.toolID === "update_goal") {
        output.description = "Mark the current thread goal complete. Only accepts status=complete.";
      }
      if (input.toolID === "set_goal") {
        output.description = "Set a new autonomous goal. Resets any existing goal.";
      }
    },

    "chat.message": async (input: any, output: any) => {
      const sessionID = input?.sessionID;
      if (!sessionID) return;

      for (const part of output?.parts ?? []) {
        if (part.type !== "text") continue;
        const sync = parseGoalSync(part.text);
        if (!sync) continue;

        const sess = getSession(sessionID);
        const { action, goal: incomingGoal } = sync;

        switch (action) {
          case "pause": {
            if (!incomingGoal) break;
            const now = Date.now();
            const elapsed = Math.round((now - sess.goal!.updatedAt) / 1000);
            const updated: GoalState = {
              ...incomingGoal,
              timeUsedSeconds: sess.goal!.timeUsedSeconds + elapsed,
              updatedAt: now,
            };
            sess.goal = updated;
            writeStateSync(directory, { goal: updated, statusBarEnabled: sess.statusBarEnabled }, sessionID);
            break;
          }
          case "resume": {
            if (!incomingGoal) break;
            sess.goal = incomingGoal;
            writeStateSync(directory, { goal: incomingGoal, statusBarEnabled: sess.statusBarEnabled }, sessionID);
            (async () => {
              const idle = await isSessionIdle(sessionID);
              if (idle) queueContinuation(sessionID, incomingGoal);
            })();
            break;
          }
          case "clear": {
            if (sess.goal) {
              const now = Date.now();
              const elapsed = Math.round((now - sess.goal.updatedAt) / 1000);
              const finalGoal: GoalState = {
                ...sess.goal,
                timeUsedSeconds: sess.goal.timeUsedSeconds + elapsed,
                updatedAt: now,
              };
              writeStateSync(directory, { goal: finalGoal, statusBarEnabled: sess.statusBarEnabled }, sessionID);
            }
            sess.goal = null;
            sess.processedStepParts.clear();
            break;
          }
        }

        part.text = action === "resume"
          ? continuationPrompt(incomingGoal!)
          : action === "pause"
            ? goalPausedPrompt(incomingGoal!)
            : action === "clear"
              ? goalClearedPrompt(incomingGoal!)
              : part.text;
        part.synthetic = true;
        break;
      }
    },

    "command.execute.before": async (input: { command: string; sessionID: string; arguments: string }, output: any) => {
      if (input.command !== "goal") return;
      output.stop = true;

      const sessionID = input.sessionID;
      const sess = getSession(sessionID);
      const result = parseGoalCommand(input.arguments);
      const now = Date.now();

      switch (result.command) {
        case "status": {
          showToast(sess.goal ? statusLine(sess.goal) || "Goal" : "No active goal");
          replaceParts(output, [{ type: "text", text: STEERING_NOOP, synthetic: true }]);
          return;
        }

        case "clear": {
          if (!sess.goal) {
            replaceParts(output, [{ type: "text", text: STEERING_NOOP, synthetic: true }]);
            return;
          }
          const previous = sess.goal;
          const elapsed = Math.round((now - previous.updatedAt) / 1000);
          const finalGoal: GoalState = { ...previous, timeUsedSeconds: previous.timeUsedSeconds + elapsed, updatedAt: now };
          clearState(directory, sessionID, sess.statusBarEnabled);
          sess.goal = null;
          sess.processedStepParts.clear();
          showToast(formatGoalResponse("cleared", finalGoal), "info");
          injectPrompt(sessionID, goalClearedPrompt(finalGoal), true);
          replaceParts(output, [{ type: "text", text: STEERING_NOOP, synthetic: true }]);
          return;
        }

        case "pause":
        case "resume": {
          if (!sess.goal) {
            replaceParts(output, [{ type: "text", text: STEERING_NOOP, synthetic: true }]);
            return;
          }
          const status: GoalState["status"] = result.command === "pause" ? "paused" : "active";
          const kind: GoalEventKind = status === "active" ? "resumed" : "paused";
          let next: GoalState;
          if (status === "paused") {
            const elapsed = Math.round((now - sess.goal.updatedAt) / 1000);
            next = { ...sess.goal, status, timeUsedSeconds: sess.goal.timeUsedSeconds + elapsed, updatedAt: now };
          } else {
            next = { ...sess.goal, status, updatedAt: now };
          }
          persistSync(sessionID, next);
          showToast(formatGoalResponse(kind, next), status === "paused" ? "warning" : "info");
          if (status === "paused") {
            injectPrompt(sessionID, goalPausedPrompt(next), true);
          } else {
            (async () => {
              const idle = await isSessionIdle(sessionID);
              if (idle) queueContinuation(sessionID, next);
            })();
          }
          replaceParts(output, [{ type: "text", text: STEERING_NOOP, synthetic: true }]);
          return;
        }

        case "statusbar": {
          const value = result.statusBarValue || "toggle";
          sess.statusBarEnabled = value === "on" ? true : value === "off" ? false : !sess.statusBarEnabled;
          writeStateSync(directory, { goal: sess.goal, statusBarEnabled: sess.statusBarEnabled }, sessionID);
          showToast(`Goal status bar ${sess.statusBarEnabled ? "enabled" : "disabled"}.`);
          replaceParts(output, [{ type: "text", text: STEERING_NOOP, synthetic: true }]);
          return;
        }

        case "set": {
          if (result.error) {
            replaceParts(output, [{ type: "text", text: result.error }]);
            return;
          }
          if (!result.objective) {
            replaceParts(output, [{ type: "text", text: "Usage: /goal [--tokens 50k] <objective>" }]);
            return;
          }
          if (sess.goal && sess.goal.status !== "complete") {
            replaceParts(output, [{ type: "text", text: `Replace goal?\nCurrent: ${sess.goal.objective}\n\nNew: ${result.objective}` }]);
            return;
          }
          const next: GoalState = {
            version: 1,
            id: generateGoalId(),
            objective: result.objective,
            status: "active",
            tokenBudget: result.tokenBudget ?? null,
            tokensUsed: 0,
            timeUsedSeconds: 0,
            createdAt: now,
            updatedAt: now,
          };
          persistSync(sessionID, next);
          const userMsg = `[User set goal via /goal: ${input.arguments}]`;
          replaceParts(output, [{ type: "text", text: continuationPrompt(next) + `\n\n${userMsg}` }]);
          showToast(formatGoalResponse("active", next), "success");
          return;
        }
      }
    },

    event: async ({ event }: { event: any }) => {
      const props = event.properties || {};
      const sessionID = props.sessionID;
      if (!sessionID) return;
      const sess = getSession(sessionID);

      switch (event.type) {
        case "session.created": {
          const prev = readState(directory, sessionID);
          sess.goal = prev.goal;
          sess.statusBarEnabled = prev.statusBarEnabled;
          sess.continuationPending = false;
          sess.processedStepParts.clear();
          if (sess.goal?.status === "active") {
            const now = Date.now();
            const elapsed = Math.round((now - sess.goal.updatedAt) / 1000);
            sess.goal = { ...sess.goal, status: "paused", timeUsedSeconds: sess.goal.timeUsedSeconds + elapsed, updatedAt: now };
            persistSync(sessionID, sess.goal);
          }
          break;
        }

        case "message.part.updated": {
          if (!sess.goal || sess.goal.status !== "active") break;
          const part = props.part;
          if (!part || part.type !== "step-finish") break;
          if (sess.processedStepParts.has(part.id)) break;
          const stepTokens = tokenTotalFromStepTokens(part.tokens);
          if (stepTokens <= 0) break;
          sess.processedStepParts.add(part.id);
          let next: GoalState = {
            ...sess.goal,
            tokensUsed: sess.goal.tokensUsed + stepTokens,
          };
          if (next.tokenBudget != null && next.tokensUsed >= next.tokenBudget) {
            next = { ...next, status: "budget_limited" };
          }
          sess.goal = next;
          persistAsync(sessionID, sess.goal);
          break;
        }

        case "session.idle": {
          if (!sess.goal || sess.goal.status !== "active") break;
          const now = Date.now();
          const elapsed = Math.round((now - sess.goal.updatedAt) / 1000);
          let next: GoalState = {
            ...sess.goal,
            timeUsedSeconds: sess.goal.timeUsedSeconds + elapsed,
            updatedAt: now,
          };
          if (next.tokenBudget != null && next.tokensUsed >= next.tokenBudget) {
            next = { ...next, status: "budget_limited" };
          }
          sess.goal = next;
          sess.processedStepParts.clear();
          persistSync(sessionID, next);
          if (sess.goal.status === "budget_limited") {
            await injectPrompt(sessionID, budgetLimitPrompt(sess.goal));
          } else {
            queueContinuation(sessionID, sess.goal);
          }
          break;
        }

        case "session.error": {
          sess.continuationPending = false;
          break;
        }
      }
    },
  };
}
