/**
 * Client/server-safe Folio AI settings. BYOK credentials travel per-request via
 * headers and must never be added here. No central provider key exists.
 *
 * Folio does not count or limit AI usage: people bring their own provider key,
 * so any quota is between them and their provider. The limits below only keep a
 * single request a sensible size.
 */
export const FOLIO_AI_CONFIG = {
  provider: "byok" as const,
  modelId: "user-provided",
  modelName: "Your AI model",
  // Today's models read far more than the old 4,096-token limit. A real plan (a project with
  // milestones, tasks and sub-tasks) needs room to be written, and Folio AI needs room to read
  // your workspace, so these limits are sized for planning, not for one-line answers.
  contextWindowTokens: 32_000,
  maxInputCharacters: 8_000,
  maxOutputTokens: 8_192,
  maxRequestTokens: 40_000,
  approximateCharactersPerToken: 4,
  maxContextMessages: 16,
  maxContextCharacters: 24_000,
  heartbeatIntervalMilliseconds: 10_000,
  staleTaskTimeoutMilliseconds: 60_000,
  /** While the server is waiting on your AI provider it keeps the task alive itself, this often. */
  serverHeartbeatIntervalMilliseconds: 10_000,
  /** If your AI provider sends nothing at all for this long, stop waiting and say so. */
  firstTokenTimeoutMilliseconds: 120_000,
  inactivityStallMilliseconds: 300_000,
  longRunningThresholdMilliseconds: 20_000,
  extendedRunningThresholdMilliseconds: 180_000,
  historyMessageLimit: 40,
} as const;

export function approximateHumanSize(bytes: number): string {
  if (bytes >= 1_000_000_000) return `${(bytes / 1_000_000_000).toFixed(1)} GB`;
  return `${Math.round(bytes / 1_000_000)} MB`;
}

export function estimateTokenCount(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / FOLIO_AI_CONFIG.approximateCharactersPerToken);
}
