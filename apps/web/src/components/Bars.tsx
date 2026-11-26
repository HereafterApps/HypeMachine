// Copyright (c) 2026 Raahil Kulshreshtha

import type { ReactNode } from 'react';

/** Horizontal bar drawn with plain CSS; `value / max` sets the fill. */
export function Bar({ value, max, tone = 'accent' }: { value: number; max: number; tone?: string }) {
  const percent = max > 0 ? Math.max(0, Math.min(100, (value / max) * 100)) : 0;
  return (
    <div className="bar" role="presentation">
      <div className={`bar-fill tone-${tone}`} style={{ width: `${percent}%` }} />
    </div>
  );
}

export interface BarRow {
  key: string;
  label: ReactNode;
  value: number;
  /** Extra text shown under the label. */
  sub?: ReactNode;
}

/** Ranked list: label, bar, formatted value. */
export function BarList({
  rows,
  format,
  tone,
  empty,
}: {
  rows: BarRow[];
  format: (value: number) => string;
  tone?: string;
  /** Shown instead of the list when there are no rows. */
  empty: ReactNode;
}) {
  if (rows.length === 0) return <p className="muted small">{empty}</p>;
  const max = Math.max(...rows.map((row) => row.value), 0);
  return (
    <div className="bar-list">
      {rows.map((row) => (
        <div className="bar-row" key={row.key}>
          <div className="bar-label">
            {row.label}
            {row.sub && <div className="muted small">{row.sub}</div>}
          </div>
          <Bar value={row.value} max={max} tone={tone} />
          <div className="bar-value">{format(row.value)}</div>
        </div>
      ))}
    </div>
  );
}
