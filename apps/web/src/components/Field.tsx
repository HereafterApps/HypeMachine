// Copyright (c) 2026 Raahil Kulshreshtha

import type { CSSProperties, ReactNode } from 'react';
import { label as enumLabel } from '../lib/format';

/** Labelled form control with an optional hint underneath. */
export function Field({
  label,
  hint,
  children,
  style,
  required,
}: {
  label: ReactNode;
  hint?: ReactNode;
  children: ReactNode;
  style?: CSSProperties;
  required?: boolean;
}) {
  return (
    <label className="field" style={style}>
      <span>
        {label}
        {required && <span className="required"> (required)</span>}
      </span>
      {children}
      {hint && <span className="hint">{hint}</span>}
    </label>
  );
}

/** Select over a list of enum values, shown with readable labels. */
export function EnumSelect({
  value,
  options,
  onChange,
  emptyLabel,
  format = enumLabel,
  disabled,
}: {
  value: string;
  options: readonly string[];
  onChange: (value: string) => void;
  /** When set, adds an empty first option with this text. */
  emptyLabel?: string;
  format?: (value: string) => string;
  disabled?: boolean;
}) {
  return (
    <select value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
      {emptyLabel !== undefined && <option value="">{emptyLabel}</option>}
      {options.map((option) => (
        <option key={option} value={option}>
          {format(option)}
        </option>
      ))}
    </select>
  );
}

/** Checkbox with its label on the same line. */
export function Check({
  checked,
  onChange,
  children,
  disabled,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  children: ReactNode;
  disabled?: boolean;
}) {
  return (
    <label className="check">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>{children}</span>
    </label>
  );
}
