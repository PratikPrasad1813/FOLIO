/**
 * Which Folio AI replies this server is writing right now.
 *
 * A reply that is still streaming from the AI provider is, by definition, not stopped.
 * The task checker (reconcileStaleAITasks) uses this list so it can never mark a live
 * reply "Worker stopped before completion", whatever happens to the browser's or the
 * database's check-ins. The list lives on `globalThis` so it survives code reloads in
 * development.
 */
const KEY = Symbol.for("folio.ai.liveGenerations");

function registry(): Map<string, number> {
  const holder = globalThis as { [KEY]?: Map<string, number> };
  return (holder[KEY] ??= new Map<string, number>());
}

/** Called when a reply starts streaming. Counted, so a quick retry cannot end the earlier one's claim early. */
export function markGenerationLive(taskId: string): void {
  const live = registry();
  live.set(taskId, (live.get(taskId) ?? 0) + 1);
}

/** Called when the reply stops streaming, however it ended. */
export function markGenerationDone(taskId: string): void {
  const live = registry();
  const count = (live.get(taskId) ?? 0) - 1;
  if (count > 0) live.set(taskId, count);
  else live.delete(taskId);
}

export function liveGenerationIds(): string[] {
  return [...registry().keys()];
}
