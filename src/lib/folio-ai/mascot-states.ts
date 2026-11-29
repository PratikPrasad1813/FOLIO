/**
 * Every mood the Folio AI mascot can show. Kept apart from the component so
 * the logic and the tests can use it without loading any UI.
 *
 * Working states (what the assistant is doing): idle, thinking, processing,
 * responding, success, error.
 * Feelings (how it reacts): happy, excited, love, wink, surprised, confused,
 * sad, sleepy, curious, listening, focused, calm.
 */
export type AIAvatarState =
  | "idle" | "thinking" | "processing" | "responding" | "success" | "error"
  | "happy" | "excited" | "love" | "wink" | "surprised" | "confused"
  | "sad" | "sleepy" | "curious" | "listening" | "focused" | "calm";

/** Every state, in a sensible order (used by tests and the preview sheet). */
export const AI_AVATAR_STATES: readonly AIAvatarState[] = [
  "idle", "happy", "excited", "love", "wink", "calm",
  "curious", "listening", "thinking", "processing", "responding", "focused",
  "surprised", "confused", "sleepy", "sad", "error", "success",
];

/** The feelings the assistant can show when you poke it on the home screen. */
export const AI_POKE_MOODS: readonly AIAvatarState[] = ["wink", "love", "surprised", "excited", "happy", "curious"];
