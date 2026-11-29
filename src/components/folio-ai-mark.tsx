/**
 * Folio AI's face: a sheet of paper with a folded corner.
 *
 * "Folio" is a folded sheet, so the assistant is one — a dark page with two
 * simple eyes and a dog-ear in Folio's lavender. It has a range of moods; the
 * dog-ear, the eyes and (for stronger feelings) a small mouth and a few marks
 * do the acting. Everything is drawn with the app's theme colours, so it reads
 * the same in light and dark.
 *
 * Working states (what the assistant is doing): idle, thinking, processing,
 * responding, success, error.
 * Feelings (how it reacts): happy, excited, love, wink, surprised, confused,
 * sad, sleepy, curious, listening, focused, calm.
 *
 * Styles live in `src/app/folio-ai.css` (search for ".fam").
 */
import type { AIAvatarState } from "@/lib/folio-ai/mascot-states";

export { AI_AVATAR_STATES, AI_POKE_MOODS } from "@/lib/folio-ai/mascot-states";
export type { AIAvatarState } from "@/lib/folio-ai/mascot-states";

interface AIAvatarProps {
  /** What the assistant is doing or feeling right now. */
  state?: AIAvatarState;
  /** Width and height in pixels. */
  size?: number;
  /** Let the eyes blink while idle. Use for the one avatar that is the focus of the screen. */
  live?: boolean;
  /** Play the short "corner folds in" moment when the avatar first appears. */
  entrance?: boolean;
}

export function AIAvatar({ state = "idle", size = 34, live = false, entrance = false }: AIAvatarProps) {
  const classes = ["fam", `is-${state}`, live ? "is-live" : "", entrance ? "is-enter" : ""].filter(Boolean).join(" ");
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" fill="none" className={classes} aria-hidden="true" focusable="false">
      <g className="fam-all">
        {/* The page: a rounded square with its top-right corner folded over. */}
        <path className="fam-body" d="M10 0H26L40 14V30A10 10 0 0 1 30 40H10A10 10 0 0 1 0 30V10A10 10 0 0 1 10 0Z" />
        {/* The folded corner: the cut-off corner reflected across the fold line. */}
        <path className="fam-flap" d="M26 0 40 14H30A4 4 0 0 1 26 10Z" />

        <g className="fam-cheeks">
          <ellipse cx="8.4" cy="28.6" rx="2.9" ry="1.9" />
          <ellipse cx="31.6" cy="28.6" rx="2.9" ry="1.9" />
        </g>

        {/* Eyes */}
        <rect className="fam-eye is-l" x="11.6" y="17" width="4.6" height="10" rx="2.3" />
        <rect className="fam-eye is-r" x="23.8" y="17" width="4.6" height="10" rx="2.3" />
        {/* Smiling eyes (happy, excited, success) */}
        <path className="fam-joy is-l" d="M11.2 24.2Q14 19 16.8 24.2" />
        <path className="fam-joy is-r" d="M23.2 24.2Q26 19 28.8 24.2" />
        {/* Content, closed eyes (calm) */}
        <path className="fam-calm" d="M11.2 20.6Q14 25.8 16.8 20.6M23.2 20.6Q26 25.8 28.8 20.6" />
        {/* Heart eyes (love) */}
        <g className="fam-hearts">
          <path d="M14 26 10.6 22.4A2.6 2.6 0 0 1 14 19.2A2.6 2.6 0 0 1 17.4 22.4Z" />
          <path d="M26 26 22.6 22.4A2.6 2.6 0 0 1 26 19.2A2.6 2.6 0 0 1 29.4 22.4Z" />
        </g>

        {/* Mouths: only the stronger feelings use one. */}
        <path className="fam-m fam-m-smile" d="M16.6 31.4Q20 34.8 23.4 31.4" />
        <path className="fam-m-open" d="M16 30.6H24Q24 36.2 20 36.2Q16 36.2 16 30.6Z" />
        <ellipse className="fam-m-o" cx="20" cy="32.8" rx="1.9" ry="2.3" />
        <path className="fam-m fam-m-flat" d="M17.2 32.4H22.8" />
        <path className="fam-m fam-m-frown" d="M16.8 34.2Q20 31 23.2 34.2" />
        <path className="fam-m fam-m-wavy" d="M16 32.8Q18 30.8 20 32.8T24 32.8" />

        {/* Small marks that go with a feeling */}
        <g className="fam-z">
          <path d="M5 5.6H8.6L5 10H8.8" />
          <path d="M9.8 1.8H12.4L9.8 5H12.5" />
        </g>
        <path className="fam-q" d="M5.2 6.6C5.2 4.9 6.5 3.8 8.2 3.8S11.1 4.9 11.1 6.4C11.1 8.3 8.6 8.4 8.6 10.3M8.6 12.7V12.8" />
        <path className="fam-spark is-a" d="M7 3.4Q7 6.4 10 6.4Q7 6.4 7 9.4Q7 6.4 4 6.4Q7 6.4 7 3.4Z" />
        <path className="fam-spark is-b" d="M34 29.4Q34 32 36.6 32Q34 32 34 34.6Q34 32 31.4 32Q34 32 34 29.4Z" />
        <path className="fam-tear" d="M9.6 26.2Q7.6 28.8 9.6 30.2Q11.6 28.8 9.6 26.2Z" />
      </g>
    </svg>
  );
}
