"use client";
import { useState } from "react";
import { AlertTriangle, Check, RotateCcw, Wand2 } from "lucide-react";
import { Spinner } from "@/components/ui";
import { ACTION_BY_ID } from "@/lib/folio-ai/actions";
import { describePlan, summarisePlan, type PlanActionLike, type PreviewStep } from "@/lib/folio-ai/plan-preview";
import type { AIActionResult } from "@/lib/folio-ai/types";

const COLLAPSED_LINES = 8;

function PlanStep({ step }: { step: PreviewStep }) {
  const [expanded, setExpanded] = useState(false);
  const lines = step.lines.filter(line => line.text || line.chips.length);
  if (!lines.length && step.kind !== "other") return null;
  const shown = expanded ? lines : lines.slice(0, COLLAPSED_LINES);
  return (
    <section className={`fa-plan-step is-${step.kind}${step.nested ? " is-nested" : ""}${step.destructive ? " is-destructive" : ""}`}>
      <h4>{step.heading}</h4>
      {shown.length > 0 && (
        <ul>
          {shown.map((line, index) => (
            <li key={`${line.text}-${index}`}>
              <span className="fa-plan-text">{line.text || "—"}</span>
              {line.chips.length > 0 && (
                <span className="fa-plan-chips">
                  {line.chips.map(chip => <span className="fa-param-chip" key={chip}>{chip}</span>)}
                </span>
              )}
              {line.note && <small>{line.note}</small>}
            </li>
          ))}
        </ul>
      )}
      {lines.length > COLLAPSED_LINES && (
        <button type="button" className="fa-plan-more" onClick={() => setExpanded(value => !value)}>
          {expanded ? "Show fewer" : `Show ${lines.length - COLLAPSED_LINES} more`}
        </button>
      )}
    </section>
  );
}

export interface ActionPreviewCardProps {
  messageId: string;
  actions: PlanActionLike[];
  status: "pending" | "running" | "done" | "error";
  results?: AIActionResult[];
  /** Names of items that already exist (id → name), so a change reads as "Finish chapter 3" and not as an id. */
  names?: ReadonlyMap<string, string>;
  onExecute: (messageId: string, actions: PlanActionLike[]) => void;
}

export function ActionPreviewCard({ messageId, actions, status, results, names, onExecute }: ActionPreviewCardProps) {
  const [confirmed, setConfirmed] = useState(false);
  const needsConfirmation = actions.some(entry => ACTION_BY_ID[entry.id]?.confirmation !== "none");
  const running = status === "running";
  const hasFailedResults = results?.some(result => !result.ok);
  const isPartial = status === "done" && hasFailedResults;
  const isDoneAll = status === "done" && !hasFailedResults;
  const steps = describePlan(actions, names);

  const statusBadge =
    status === "pending"
      ? { label: "Ready for review", className: "is-waiting" }
      : running
        ? { label: "Running…", className: "is-running" }
        : isPartial
          ? { label: "Partially completed", className: "is-waiting" }
          : isDoneAll
            ? { label: "Completed", className: "is-completed" }
            : { label: "Failed", className: "is-failed" };

  return (
    <div className={`fa-action-preview ${needsConfirmation ? "is-sensitive" : ""} ${running ? "is-running" : ""}`}>
      <div className="fa-action-head">
        <span><Wand2 size={14} /></span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <strong>{status === "done" ? "What was set up" : "Plan for your review"}</strong>
          <small>{summarisePlan(actions)} · nothing changes until you approve</small>
        </div>
        <span className={`fa-task-badge ${statusBadge.className}`}>{statusBadge.label}</span>
      </div>
      <div className="fa-plan">
        {steps.map(step => <PlanStep key={step.key} step={step} />)}
      </div>
      {needsConfirmation && status === "pending" && (
        <label className="fa-confirm-row">
          <input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />
          <span>This plan deletes or removes something. I understand and want to run it.</span>
        </label>
      )}
      {status === "pending" && (
        <div className="fa-action-actions">
          <button
            type="button"
            className="pj-btn is-primary is-sm"
            disabled={(needsConfirmation && !confirmed) || running}
            onClick={() => onExecute(messageId, actions)}
          >
            {running ? <Spinner size={13} /> : <Check size={13} />}
            {running ? "Setting up…" : "Approve & run"}
          </button>
        </div>
      )}
      {status === "running" && (
        <p className="fa-action-status" role="status">
          <Spinner size={13} />
          Setting this up in your workspace…
        </p>
      )}
      {status === "done" && results && (
        <div className="fa-action-results">
          {results.map((result, index) => (
            <p key={`${result.actionId}-${index}`} className={result.ok ? "is-ok" : "is-error"}>
              <span>{result.ok ? <Check size={12} /> : <AlertTriangle size={12} />}</span>
              {result.ok ? result.summary : `${result.summary}${result.error && !result.summary.includes(result.error) ? ` ${result.error}` : ""}`}
            </p>
          ))}
        </div>
      )}
      {status === "error" && (
        <div style={{ padding: "0 12px 10px", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
          <p className="fa-action-status is-error" role="alert" style={{ margin: 0 }}>
            <AlertTriangle size={13} />
            Folio couldn’t finish running this plan. Look through your workspace first, in case some steps went through, then try again.
          </p>
          <button type="button" className="pj-btn is-secondary is-sm" onClick={() => onExecute(messageId, actions)}>
            <RotateCcw size={12} />
            Try again
          </button>
        </div>
      )}
    </div>
  );
}
