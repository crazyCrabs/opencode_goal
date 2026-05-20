import { existsSync, mkdirSync, readFileSync, writeFileSync, writeFile } from "fs";
import { join, dirname } from "path";
import type { GoalState, GoalPersistence } from "./types";

const STATE_DIR = ".opencode-goal";
const STATE_FILE = "state.json";
const SESSION_DIR = "sessions";

let writeTimer: ReturnType<typeof setTimeout> | null = null;
let pendingData: GoalPersistence | null = null;
let pendingDir = "";
let pendingSession = "";

export function getStateFilePath(directory: string, sessionID?: string): string {
  if (sessionID) {
    return join(directory, STATE_DIR, SESSION_DIR, `${sessionID}.json`);
  }
  return join(directory, STATE_DIR, STATE_FILE);
}

function ensureDir(filePath: string) {
  const dir = dirname(filePath);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
}

export function readState(directory: string, sessionID?: string): GoalPersistence {
  const filePath = getStateFilePath(directory, sessionID);
  if (!existsSync(filePath)) {
    return { goal: null, statusBarEnabled: true };
  }
  try {
    const content = readFileSync(filePath, "utf-8");
    return JSON.parse(content) as GoalPersistence;
  } catch {
    return { goal: null, statusBarEnabled: true };
  }
}

export function writeStateAsync(directory: string, data: GoalPersistence, sessionID?: string): void {
  pendingDir = directory;
  pendingData = data;
  pendingSession = sessionID || "";
  if (writeTimer) return;
  writeTimer = setTimeout(() => {
    writeTimer = null;
    if (!pendingData) return;
    const d = pendingDir;
    const p = pendingData;
    const s = pendingSession;
    pendingData = null;
    const filePath = getStateFilePath(d, s || undefined);
    try {
      ensureDir(filePath);
      writeFile(filePath, JSON.stringify(p, null, 2), "utf-8", () => {});
    } catch {
      // silent
    }
  }, 100);
}

export function writeStateSync(directory: string, data: GoalPersistence, sessionID?: string): boolean {
  const filePath = getStateFilePath(directory, sessionID);
  try {
    ensureDir(filePath);
    if (writeTimer) {
      clearTimeout(writeTimer);
      writeTimer = null;
      pendingData = null;
    }
    writeFileSync(filePath, JSON.stringify(data, null, 2), "utf-8");
    return true;
  } catch {
    return false;
  }
}

export function clearState(directory: string, sessionID?: string, statusBarEnabled?: boolean): boolean {
  return writeStateSync(directory, { goal: null, statusBarEnabled: statusBarEnabled ?? true }, sessionID);
}

export function generateGoalId(): string {
  return `${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}
