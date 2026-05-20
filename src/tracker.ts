export type StepTokens = {
  total?: number;
  input?: number;
  output?: number;
  reasoning?: number;
  cache?: { read?: number; write?: number };
} | null | undefined;

export function tokenTotalFromStepTokens(tokens: StepTokens): number {
  if (!tokens) return 0;
  if (typeof tokens.total === "number" && tokens.total > 0) return tokens.total;
  const input = Number(tokens.input) || 0;
  const output = Number(tokens.output) || 0;
  const reasoning = Number(tokens.reasoning) || 0;
  const cacheRead = Number(tokens.cache?.read) || 0;
  const cacheWrite = Number(tokens.cache?.write) || 0;
  return Math.max(0, input + output + reasoning + cacheRead + cacheWrite);
}
