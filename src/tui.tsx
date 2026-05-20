import type { TuiPlugin, TuiPluginApi, TuiPluginMeta } from "@opencode-ai/plugin/tui";
import { createSignal, onCleanup, Show } from "solid-js";
import { readFileSync, existsSync, writeFileSync, mkdirSync } from "fs";
import { join, dirname } from "path";
import type { GoalState, GoalPersistence } from "./types";
import { formatTokens, formatElapsed, truncateObjective, goalEventLabel } from "./format";

const STATE_DIR = ".opencode-goal";
const SESSION_DIR = "sessions";

const GOAL_SYNC_PREFIX = "[goal-sync:";

function loadSessionState(dir: string, sessionID: string): GoalPersistence {
  try {
    const statePath = join(dir, STATE_DIR, SESSION_DIR, `${sessionID}.json`);
    if (!existsSync(statePath)) return { goal: null, statusBarEnabled: true };
    const raw = readFileSync(statePath, "utf-8");
    const data = JSON.parse(raw);
    return { goal: data.goal || null, statusBarEnabled: data.statusBarEnabled !== false };
  } catch {
    return { goal: null, statusBarEnabled: true };
  }
}

function saveSessionState(dir: string, sessionID: string, data: GoalPersistence) {
  const statePath = join(dir, STATE_DIR, SESSION_DIR, `${sessionID}.json`);
  const stateDir = dirname(statePath);
  if (!existsSync(stateDir)) mkdirSync(stateDir, { recursive: true });
  writeFileSync(statePath, JSON.stringify(data, null, 2), "utf-8");
}

function statusColor(status: GoalState["status"]): string {
  switch (status) {
    case "active": return "green";
    case "paused": return "yellow";
    case "budget_limited": return "red";
    case "complete": return "cyan";
  }
}

function statusLabel(status: GoalState["status"]): string {
  switch (status) {
    case "active": return "Active";
    case "paused": return "Paused";
    case "budget_limited": return "Budget Limited";
    case "complete": return "Complete";
  }
}

function sendGoalSync(api: TuiPluginApi, dir: string, sessionID: string, action: string, state: GoalState | null) {
  try {
    const payload = JSON.stringify({ action, goal: state });
    api.client.session.promptAsync({
      sessionID,
      directory: dir,
      noReply: action !== "resume",
      parts: [{ type: "text" as const, text: `${GOAL_SYNC_PREFIX}${payload}]` }],
    });
  } catch {
    // silent
  }
}

function GoalSidebarView(props: { api: TuiPluginApi; dir: string; sessionID: string; data: GoalPersistence; refresh: () => void }) {
  const goal = () => props.data.goal;
  const theme = () => props.api.theme.current;
  const statusBarEnabled = () => props.data.statusBarEnabled;

  const handlePause = () => {
    const g = goal();
    if (!g || g.status !== "active") return;
    const now = Date.now();
    const elapsed = Math.round((now - g.updatedAt) / 1000);
    const next: GoalState = { ...g, status: "paused", timeUsedSeconds: g.timeUsedSeconds + elapsed, updatedAt: now };
    saveSessionState(props.dir, props.sessionID, { goal: next, statusBarEnabled: statusBarEnabled() });
    props.refresh();
    sendGoalSync(props.api, props.dir, props.sessionID, "pause", next);
    props.api.ui.toast({ variant: "warning", message: goalEventLabel("paused"), duration: 2000 });
  };

  const handleResume = () => {
    const g = goal();
    if (!g || g.status !== "paused") return;
    const next: GoalState = { ...g, status: "active", updatedAt: Date.now() };
    saveSessionState(props.dir, props.sessionID, { goal: next, statusBarEnabled: statusBarEnabled() });
    props.refresh();
    sendGoalSync(props.api, props.dir, props.sessionID, "resume", next);
    props.api.ui.toast({ variant: "info", message: goalEventLabel("resumed"), duration: 2000 });
  };

  const handleClear = () => {
    const g = goal();
    if (!g) return;
    const now = Date.now();
    const elapsed = g.status === "active" ? Math.round((now - g.updatedAt) / 1000) : 0;
    const finalGoal: GoalState = { ...g, timeUsedSeconds: g.timeUsedSeconds + elapsed, updatedAt: now };
    saveSessionState(props.dir, props.sessionID, { goal: null, statusBarEnabled: statusBarEnabled() });
    props.refresh();
    sendGoalSync(props.api, props.dir, props.sessionID, "clear", finalGoal);
    props.api.ui.toast({ variant: "info", message: goalEventLabel("cleared"), duration: 2000 });
  };

  const handleStatusBarToggle = () => {
    const next = !statusBarEnabled();
    saveSessionState(props.dir, props.sessionID, { goal: goal(), statusBarEnabled: next });
    props.refresh();
    props.api.ui.toast({ variant: "info", message: `Goal status bar ${next ? "enabled" : "disabled"}`, duration: 2000 });
  };

  return (
    <box flexDirection="column" paddingX={1}>
      <text fg={theme().textMuted}>─────────────</text>
      <text fg={theme().text}>Goal</text>
      <Show when={goal()}>
        {(g) => {
          const color = () => statusColor(g().status);
          const budget = () => {
            const effectiveTime = g().status === "active"
              ? g().timeUsedSeconds + Math.round((Date.now() - g().updatedAt) / 1000)
              : g().timeUsedSeconds;
            if (g().tokenBudget) {
              return `${formatTokens(g().tokensUsed)} / ${formatTokens(g().tokenBudget!)} (${formatElapsed(effectiveTime)})`;
            }
            return formatElapsed(effectiveTime);
          };
          return (
            <box flexDirection="column" gap={0}>
              <text fg={color()}>{statusLabel(g().status)}</text>
              <text fg={theme().text}>{truncateObjective(g().objective)}</text>
              <text fg={theme().textMuted}>{budget()}</text>
              <box flexDirection="row" gap={1} paddingTop={1}>
                <Show when={g().status === "active"}>
                  <box
                    onMouseUp={handlePause}
                    backgroundColor={theme().border}
                    paddingLeft={1}
                    paddingRight={1}
                  >
                    <text fg={theme().text}>pause</text>
                  </box>
                </Show>
                <Show when={g().status === "paused"}>
                  <box
                    onMouseUp={handleResume}
                    backgroundColor={theme().border}
                    paddingLeft={1}
                    paddingRight={1}
                  >
                    <text fg={theme().text}>resume</text>
                  </box>
                </Show>
                <Show when={g().status !== "complete"}>
                  <box
                    onMouseUp={handleClear}
                    backgroundColor={theme().border}
                    paddingLeft={1}
                    paddingRight={1}
                  >
                    <text fg={theme().text}>clear</text>
                  </box>
                </Show>
              </box>
            </box>
          );
        }}
      </Show>
      <Show when={!goal()}>
        <text fg={theme().textMuted}>No active goal</text>
      </Show>
      <text fg={theme().textMuted}>─────────────</text>
    </box>
  );
}

const tui: TuiPlugin = async (api: TuiPluginApi, _options: unknown, _meta: TuiPluginMeta) => {
  const dir = api.state?.path?.directory;
  const [tick, setTick] = createSignal(0);

  const refresh = () => setTick((t: number) => t + 1);
  const interval = setInterval(refresh, 1000);
  onCleanup(() => clearInterval(interval));

  api.event.on("message.updated", () => refresh());

  api.keymap.registerLayer({
    commands: [
      {
        name: "goal.pause",
        title: "Goal: Pause",
        category: "Plugin",
        namespace: "palette",
        slashName: "goal-pause",
        run() {
          const route = api.route.current;
          if (route.name !== "session") return;
          const sessionID: string = (route.params as any)?.sessionID ?? "";
          if (!dir || !sessionID) return;
          const data = loadSessionState(dir, sessionID);
          if (!data.goal || data.goal.status !== "active") {
            api.ui.toast({ variant: "warning", message: "No active goal to pause", duration: 2000 });
            return;
          }
          const now = Date.now();
          const elapsed = Math.round((now - data.goal.updatedAt) / 1000);
          const next: GoalState = { ...data.goal, status: "paused", timeUsedSeconds: data.goal.timeUsedSeconds + elapsed, updatedAt: now };
          saveSessionState(dir, sessionID, { goal: next, statusBarEnabled: data.statusBarEnabled });
          refresh();
          sendGoalSync(api, dir, sessionID, "pause", next);
          api.ui.toast({ variant: "warning", message: goalEventLabel("paused"), duration: 2000 });
        },
      },
      {
        name: "goal.resume",
        title: "Goal: Resume",
        category: "Plugin",
        namespace: "palette",
        slashName: "goal-resume",
        run() {
          const route = api.route.current;
          if (route.name !== "session") return;
          const sessionID: string = (route.params as any)?.sessionID ?? "";
          if (!dir || !sessionID) return;
          const data = loadSessionState(dir, sessionID);
          if (!data.goal || data.goal.status !== "paused") {
            api.ui.toast({ variant: "warning", message: "No paused goal to resume", duration: 2000 });
            return;
          }
          const next: GoalState = { ...data.goal, status: "active", updatedAt: Date.now() };
          saveSessionState(dir, sessionID, { goal: next, statusBarEnabled: data.statusBarEnabled });
          refresh();
          sendGoalSync(api, dir, sessionID, "resume", next);
          api.ui.toast({ variant: "info", message: goalEventLabel("resumed"), duration: 2000 });
        },
      },
      {
        name: "goal.clear",
        title: "Goal: Clear",
        category: "Plugin",
        namespace: "palette",
        slashName: "goal-clear",
        run() {
          const route = api.route.current;
          if (route.name !== "session") return;
          const sessionID: string = (route.params as any)?.sessionID ?? "";
          if (!dir || !sessionID) return;
          const data = loadSessionState(dir, sessionID);
          if (!data.goal) {
            api.ui.toast({ variant: "warning", message: "No goal to clear", duration: 2000 });
            return;
          }
          const previous = data.goal;
          const now = Date.now();
          const elapsed = previous.status === "active" ? Math.round((now - previous.updatedAt) / 1000) : 0;
          const finalGoal: GoalState = { ...previous, timeUsedSeconds: previous.timeUsedSeconds + elapsed, updatedAt: now };
          saveSessionState(dir, sessionID, { goal: null, statusBarEnabled: data.statusBarEnabled });
          refresh();
          sendGoalSync(api, dir, sessionID, "clear", finalGoal);
          api.ui.toast({ variant: "info", message: goalEventLabel("cleared"), duration: 2000 });
        },
      },
      {
        name: "goal.status",
        title: "Goal: Status",
        category: "Plugin",
        namespace: "palette",
        slashName: "goal-status",
        run() {
          const route = api.route.current;
          if (route.name !== "session") return;
          const sessionID: string = (route.params as any)?.sessionID ?? "";
          if (!dir || !sessionID) return;
          const data = loadSessionState(dir, sessionID);
          if (!data.goal) {
            api.ui.toast({ variant: "info", message: "No active goal", duration: 2000 });
            return;
          }
          const g = data.goal;
          const budget = g.tokenBudget
            ? `${formatTokens(g.tokensUsed)} / ${formatTokens(g.tokenBudget!)}`
            : formatElapsed(g.timeUsedSeconds);
          api.ui.toast({
            variant: "info",
            message: `${statusLabel(g.status)}\n${g.objective}\n${budget}`,
            duration: 3000,
          });
        },
      },
    ],
    bindings: [],
  });

  api.slots.register({
    slots: {
      sidebar_content(props: any) {
        tick();
        const route = api.route.current;
        const sessionID: string = route.name === "session" ? (route.params as any)?.sessionID ?? "" : "";
        if (!dir || !sessionID) return null;
        const data = loadSessionState(dir, sessionID);
        if (!data.statusBarEnabled) return null;
        if (!data.goal) return null;
        return <GoalSidebarView api={api} dir={dir} sessionID={sessionID} data={data} refresh={refresh} />;
      },
    },
  });
};

export default { id: "opencode-goal", tui };
