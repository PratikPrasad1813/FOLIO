"use client";
import { useState } from "react";
import { Check, HelpCircle, Pencil, Send } from "lucide-react";
import type { AIQuestion } from "@/lib/folio-ai/intent-pipeline";

/** The message sent for the person's choices. It is an ordinary chat message, so it is saved with the conversation. */
export function answersMessage(questions: AIQuestion[], picked: Record<string, string[]>): string {
  const lines = questions.map(question => `- ${question.question} ${(picked[question.id] ?? []).join(", ")}`);
  return `Here are my answers:\n${lines.join("\n")}`;
}

export const LET_AI_DECIDE_MESSAGE = "I'd rather not answer those. Use your best judgement, pick sensible defaults, and tell me what you assumed.";

interface QuestionCardProps {
  questions: AIQuestion[];
  /** True once the person has replied after these questions. The card then only recalls what was asked. */
  answered: boolean;
  disabled: boolean;
  onSubmit: (message: string) => void;
}

export function QuestionCard({ questions, answered, disabled, onSubmit }: QuestionCardProps) {
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [custom, setCustom] = useState<Record<string, string>>({});
  const [customOpen, setCustomOpen] = useState<Record<string, boolean>>({});

  if (answered) {
    return (
      <div className="fa-questions is-answered" aria-label="Questions Folio AI asked">
        <div className="fa-questions-head"><HelpCircle size={13} /><strong>Questions answered</strong></div>
        <ul className="fa-questions-recall">
          {questions.map(question => <li key={question.id}>{question.question}</li>)}
        </ul>
      </div>
    );
  }

  const answersFor = (question: AIQuestion): string[] => {
    const typed = (customOpen[question.id] ? custom[question.id] ?? "" : "").trim();
    const chosen = picked[question.id] ?? [];
    if (!typed) return chosen;
    return question.multiple ? [...chosen, typed] : [typed];
  };
  const complete = questions.every(question => answersFor(question).length > 0);

  const choose = (question: AIQuestion, option: string) => {
    setPicked(current => {
      const existing = current[question.id] ?? [];
      if (question.multiple) return { ...current, [question.id]: existing.includes(option) ? existing.filter(item => item !== option) : [...existing, option] };
      return { ...current, [question.id]: [option] };
    });
    if (!question.multiple) setCustomOpen(current => ({ ...current, [question.id]: false }));
  };

  const submit = () => {
    if (!complete || disabled) return;
    const final: Record<string, string[]> = {};
    for (const question of questions) final[question.id] = answersFor(question);
    onSubmit(answersMessage(questions, final));
  };

  return (
    <div className="fa-questions" role="group" aria-label="Questions from Folio AI">
      <div className="fa-questions-head">
        <HelpCircle size={13} />
        <strong>{questions.length === 1 ? "A quick question" : `${questions.length} quick questions`}</strong>
        <small>Pick an answer, or write your own</small>
      </div>
      {questions.map(question => (
        <fieldset className="fa-question" key={question.id} disabled={disabled}>
          <legend>{question.question}{question.multiple ? <em> Choose any that apply.</em> : null}</legend>
          <div className="fa-question-options" role={question.multiple ? "group" : "radiogroup"}>
            {question.options.map(option => {
              const selected = (picked[question.id] ?? []).includes(option) && !(customOpen[question.id] && !question.multiple);
              return (
                <button
                  type="button"
                  key={option}
                  className={`fa-chip${selected ? " is-selected" : ""}`}
                  role={question.multiple ? "checkbox" : "radio"}
                  aria-checked={selected}
                  onClick={() => choose(question, option)}
                >
                  {selected && <Check size={11} />}
                  {option}
                </button>
              );
            })}
            <button
              type="button"
              className={`fa-chip is-other${customOpen[question.id] ? " is-selected" : ""}`}
              aria-pressed={Boolean(customOpen[question.id])}
              onClick={() => setCustomOpen(current => ({ ...current, [question.id]: !current[question.id] }))}
            >
              <Pencil size={11} />
              Something else
            </button>
          </div>
          {customOpen[question.id] && (
            <input
              className="fa-question-input"
              type="text"
              maxLength={200}
              autoFocus
              value={custom[question.id] ?? ""}
              placeholder="Type your answer"
              aria-label={`Your own answer to: ${question.question}`}
              onChange={event => setCustom(current => ({ ...current, [question.id]: event.target.value }))}
              onKeyDown={event => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); submit(); } }}
            />
          )}
        </fieldset>
      ))}
      <div className="fa-questions-actions">
        <button type="button" className="pj-btn is-secondary is-sm" disabled={disabled} onClick={() => onSubmit(LET_AI_DECIDE_MESSAGE)}>
          You decide
        </button>
        <button type="button" className="pj-btn is-primary is-sm" disabled={disabled || !complete} onClick={submit}>
          <Send size={12} />
          Send answers
        </button>
      </div>
    </div>
  );
}
