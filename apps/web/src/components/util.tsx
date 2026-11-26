// Copyright (c) 2026 Raahil Kulshreshtha

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { label, platformLabel } from '../lib/format';

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Tiny fetch hook: loads on mount and whenever `deps` change.
 * `reload` shows the loading state again; `refresh` re-fetches quietly
 * (used by polling so the screen does not flicker).
 */
export function useLoad<T>(loader: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  // Only the newest request may write state: a slow older response must not
  // overwrite a newer one (fast filter changes, polling).
  const ticket = useRef(0);
  const loaderRef = useRef(loader);
  loaderRef.current = loader;

  const run = useCallback((quiet: boolean) => {
    const mine = ++ticket.current;
    if (!quiet) setLoading(true);
    loaderRef
      .current()
      .then((result) => {
        if (mine !== ticket.current) return;
        setData(result);
        setError(null);
      })
      .catch((e: unknown) => {
        if (mine === ticket.current) setError(errorMessage(e));
      })
      .finally(() => {
        if (mine === ticket.current) setLoading(false);
      });
  }, []);

  const reload = useCallback(() => run(false), [run]);
  const refresh = useCallback(() => run(true), [run]);

  useEffect(() => {
    run(false);
    return () => {
      // Invalidate the in-flight request when deps change or the component unmounts.
      ticket.current++;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  return { data, error, loading, reload, refresh };
}

export type ActionResult<T> = { ok: true; value: T } | { ok: false; error: string };

/** Runs one user action at a time and keeps its busy / error / success state. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);

  const run = useCallback(
    async <T,>(
      fn: () => Promise<T>,
      success?: string | ((value: T) => string | null),
    ): Promise<ActionResult<T>> => {
      setBusy(true);
      setError(null);
      setOk(null);
      try {
        const value = await fn();
        const message = typeof success === 'function' ? success(value) : success;
        if (message) setOk(message);
        return { ok: true, value };
      } catch (e) {
        const message = errorMessage(e);
        setError(message);
        return { ok: false, error: message };
      } finally {
        setBusy(false);
      }
    },
    [],
  );

  const reset = useCallback(() => {
    setError(null);
    setOk(null);
  }, []);

  return { busy, error, ok, run, reset, setError, setOk };
}

/** Calls `fn` every `ms` while `active` is true. */
export function usePolling(active: boolean, fn: () => void, ms: number) {
  const fnRef = useRef(fn);
  fnRef.current = fn;
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => fnRef.current(), ms);
    return () => window.clearInterval(timer);
  }, [active, ms]);
}

const APPROVALS_CHANGED = 'hype:approvals-changed';

/** Tells the sidebar to refresh its pending-approvals badge. */
export function notifyApprovalsChanged() {
  window.dispatchEvent(new Event(APPROVALS_CHANGED));
}

export function onApprovalsChanged(listener: () => void): () => void {
  window.addEventListener(APPROVALS_CHANGED, listener);
  return () => window.removeEventListener(APPROVALS_CHANGED, listener);
}

/** Result of a user action, shown as a toast so it survives the list reloading underneath it. */
export interface FlashMessage {
  ok: boolean;
  message: string;
}

export function Flash({ flash, onClose }: { flash: FlashMessage | null; onClose: () => void }) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    // Successes clear themselves; errors stay until dismissed.
    if (!flash?.ok) return;
    const timer = window.setTimeout(() => onCloseRef.current(), 8000);
    return () => window.clearTimeout(timer);
  }, [flash]);

  if (!flash) return null;
  return (
    <div className={`toast ${flash.ok ? 'toast-ok' : 'toast-error'}`} role={flash.ok ? 'status' : 'alert'}>
      <span>{flash.message}</span>
      <button type="button" className="link-button" onClick={onClose}>
        Dismiss
      </button>
    </div>
  );
}

// ---------- small presentational pieces ----------

export function ErrorBox({ message, children }: { message?: string | null; children?: ReactNode }) {
  if (!message && !children) return null;
  return (
    <div className="errbox" role="alert">
      {message}
      {children}
    </div>
  );
}

export function OkBox({ message }: { message?: string | null }) {
  if (!message) return null;
  return (
    <div className="okbox" role="status">
      {message}
    </div>
  );
}

export function Loading({ label: text = 'Loading...' }: { label?: string }) {
  return (
    <p className="muted loading" role="status">
      <span className="spinner" aria-hidden="true" />
      {text}
    </p>
  );
}

/** Empty state: says what is missing and what to do next. */
export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <div className="empty-title">{title}</div>
      {children && <div className="empty-body">{children}</div>}
    </div>
  );
}

export function RiskBadge({ level }: { level?: string | null }) {
  if (!level) return null;
  return <span className={`badge ${level.toLowerCase()}`}>Risk: {label(level)}</span>;
}

export function StatusBadge({ status }: { status: string }) {
  return <span className={`badge status-${status}`}>{label(status)}</span>;
}

export function PlatformBadge({ platform }: { platform: string }) {
  return <span className="badge platform">{platformLabel(platform)}</span>;
}

/** Label / value pairs laid out as a compact definition list. */
export function KeyValues({ rows }: { rows: { label: string; value: ReactNode }[] }) {
  return (
    <dl className="kv">
      {rows.map((row) => (
        <div key={row.label} className="kv-row">
          <dt>{row.label}</dt>
          <dd>{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}
