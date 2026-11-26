// Copyright (c) 2026 Raahil Kulshreshtha

export interface StepDef {
  key: string;
  label: string;
  /** Finished steps show a check mark instead of their number. */
  done?: boolean;
  /** Steps that cannot be opened yet (for example before the record exists). */
  disabled?: boolean;
}

export function Stepper({
  steps,
  current,
  onSelect,
}: {
  steps: StepDef[];
  current: string;
  onSelect: (key: string) => void;
}) {
  return (
    <ol className="stepper">
      {steps.map((step, index) => {
        const state = step.key === current ? 'current' : step.done ? 'done' : 'todo';
        return (
          <li key={step.key} className={`step ${state}`}>
            <button
              type="button"
              disabled={step.disabled}
              aria-current={step.key === current ? 'step' : undefined}
              onClick={() => onSelect(step.key)}
            >
              <span className="step-index" aria-hidden="true">
                {step.done && step.key !== current ? <span className="tick" /> : index + 1}
              </span>
              <span className="step-label">{step.label}</span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}
