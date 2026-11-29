import type { AIAvatarState } from "@/lib/folio-ai/mascot-states";
import type { AssistantStyle } from "@/lib/folio-ai/types";

/**
 * Picks the mascot's mood. Kept free of React so it can be tested on its own.
 *
 * Priority, highest first:
 *  1. Work in progress (running an action plan, thinking, answering)
 *  2. A short reaction to something that just happened (finished, failed, cancelled…)
 *  3. The connection (connecting, or needs attention)
 *  4. What you are doing (typing a message)
 *  5. The time of day, when nothing else is going on
 */
export type Daypart = "morning" | "day" | "evening" | "night";

export function daypartFor(hour: number): Daypart {
  if (hour >= 5 && hour < 11) return "morning";
  if (hour >= 11 && hour < 18) return "day";
  if (hour >= 18 && hour < 22) return "evening";
  return "night";
}

/** The current daypart on this device. Only call this in the browser. */
export function currentDaypart(): Daypart {
  return daypartFor(new Date().getHours());
}

/** What the server renders before the browser knows the time. */
export function serverDaypart(): Daypart {
  return "day";
}

/** Re-checks the time of day every few minutes (for `useSyncExternalStore`). */
export function subscribeToDaypart(onChange: () => void): () => void {
  const timer = window.setInterval(onChange, 5 * 60 * 1000);
  return () => window.clearInterval(timer);
}

export interface MoodInput {
  /** A short-lived reaction, such as the one that follows a finished reply. */
  reaction: AIAvatarState | null;
  /** A reply is being prepared or written. */
  generating: boolean;
  /** Part of the reply has already arrived. */
  replying: boolean;
  /** An action plan is being carried out. */
  runningPlan: boolean;
  connection: "idle" | "loading" | "ready" | "error";
  /** Length of the message being typed. */
  draftLength: number;
  maxInputCharacters: number;
  daypart: Daypart;
}

/** A message this long is a big one: the mascot narrows its eyes and concentrates. */
export const LONG_DRAFT_CHARACTERS = 400;

export function deriveMood(input: MoodInput): AIAvatarState {
  if (input.runningPlan) return "processing";
  if (input.generating) return input.replying ? "responding" : "thinking";
  if (input.reaction) return input.reaction;
  if (input.connection === "error") return "error";
  if (input.connection === "loading") return "curious";
  // The message box stops accepting text at the limit, so reaching it is the moment to react.
  if (input.draftLength >= input.maxInputCharacters) return "surprised";
  if (input.draftLength >= LONG_DRAFT_CHARACTERS) return "focused";
  if (input.draftLength > 0) return "listening";
  switch (input.daypart) {
    case "morning": return "happy";
    case "evening": return "calm";
    case "night": return "sleepy";
    default: return "idle";
  }
}

/** How the assistant reacts to a task that has just stopped working. */
export function reactionToTask(status: string, hasPlan: boolean): AIAvatarState | null {
  switch (status) {
    case "completed": return "happy";
    case "waiting": return hasPlan ? "wink" : "happy";
    case "failed": return "sad";
    case "cancelled": return "surprised";
    default: return null;
  }
}

/** How the assistant reacts after your action plan has been carried out. */
export function reactionToPlan(done: number, total: number): AIAvatarState {
  if (total > 0 && done === total) return "excited";
  if (done > 0) return "confused";
  return "sad";
}

/** The mood that goes with each communication style (shown while choosing one). */
export function moodForStyle(style: AssistantStyle | undefined): AIAvatarState {
  switch (style) {
    case "friendly": return "happy";
    case "motivational": return "excited";
    case "concise": return "focused";
    case "professional": return "listening";
    case "calm": return "calm";
    default: return "idle";
  }
}

/** Picks a poke reaction that is different from the last one. */
export function nextPokeMood(moods: readonly AIAvatarState[], last: AIAvatarState | null, random: number): AIAvatarState {
  const choices = moods.filter(mood => mood !== last);
  const pool = choices.length ? choices : moods;
  const index = Math.min(pool.length - 1, Math.max(0, Math.floor(random * pool.length)));
  return pool[index] ?? "happy";
}
