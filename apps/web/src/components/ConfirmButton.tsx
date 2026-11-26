// Copyright (c) 2026 Raahil Kulshreshtha

import { useState, type ReactNode } from 'react';

/**
 * Two-step button for destructive actions (archive, delete, disconnect):
 * the first click asks, the second one acts.
 */
export function ConfirmButton({
  label,
  confirmLabel,
  message,
  onConfirm,
  disabled,
  className = 'danger',
}: {
  label: ReactNode;
  /** Text of the button that actually performs the action. */
  confirmLabel: string;
  /** What will happen, in one short sentence. */
  message: string;
  onConfirm: () => void | Promise<unknown>;
  disabled?: boolean;
  className?: string;
}) {
  const [asking, setAsking] = useState(false);

  if (!asking) {
    return (
      <button type="button" className={className} disabled={disabled} onClick={() => setAsking(true)}>
        {label}
      </button>
    );
  }
  return (
    <span className="confirm" role="alertdialog" aria-label={message}>
      <span className="confirm-text">{message}</span>
      <button
        type="button"
        className="danger solid"
        disabled={disabled}
        onClick={() => {
          setAsking(false);
          void onConfirm();
        }}
      >
        {confirmLabel}
      </button>
      <button type="button" className="secondary" onClick={() => setAsking(false)}>
        Cancel
      </button>
    </span>
  );
}
