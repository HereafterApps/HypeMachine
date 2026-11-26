// Copyright (c) 2026 Raahil Kulshreshtha

import { Link, isRouteErrorResponse, useRouteError } from 'react-router-dom';

function describe(error: unknown): string {
  if (isRouteErrorResponse(error)) return `${error.status} ${error.statusText}`;
  if (error instanceof Error) return error.message;
  return String(error);
}

/**
 * Route error element: a crash while rendering a screen lands here instead of
 * leaving a blank page. `standalone` is the last-resort copy used when the
 * layout itself failed, so it brings its own page frame.
 */
export function RouteError({ standalone = false }: { standalone?: boolean }) {
  const error = useRouteError();
  const body = (
    <div className="card error-card">
      <div className="card-title">This screen hit an unexpected error</div>
      <p className="small">
        The rest of the control panel is unaffected. Reload to try again; if it keeps happening, the
        details below say what failed.
      </p>
      <pre className="body-preview">{describe(error)}</pre>
      <div className="row">
        <button type="button" onClick={() => window.location.reload()}>
          Reload this screen
        </button>
        <Link to="/">Back to the dashboard</Link>
      </div>
    </div>
  );
  return standalone ? <div className="standalone">{body}</div> : body;
}

/** Catch-all for unknown URLs. */
export function NotFoundPage() {
  return (
    <div className="card error-card">
      <div className="card-title">Page not found</div>
      <p className="small">
        There is no screen at this address. The link may be old, or the item may have been removed.
      </p>
      <div className="row">
        <Link to="/">Go to the dashboard</Link>
        <Link to="/approvals">Open the approval queue</Link>
      </div>
    </div>
  );
}
