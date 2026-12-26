// Copyright (c) 2026 Raahil Kulshreshtha

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import { api, authStatus, type ContentItem } from '../api';
import { onApprovalsChanged } from './util';

const NAV: { to: string; label: string; end?: boolean; badge?: 'approvals' }[] = [
  { to: '/', label: 'Dashboard', end: true },
  { to: '/products', label: 'Products' },
  { to: '/campaigns', label: 'Campaigns' },
  { to: '/personas', label: 'Personas' },
  { to: '/accounts', label: 'Accounts' },
  { to: '/content', label: 'Content Queue' },
  { to: '/approvals', label: 'Approvals', badge: 'approvals' },
  { to: '/calendar', label: 'Calendar' },
  { to: '/assets', label: 'Assets' },
  { to: '/analytics', label: 'Analytics' },
  { to: '/settings', label: 'Settings' },
];

/** Items waiting on the operator; refreshed on navigation, on approval actions, and every minute. */
function usePendingApprovals(): number | null {
  const location = useLocation();
  const [count, setCount] = useState<number | null>(null);

  const load = useCallback(() => {
    api
      .get<ContentItem[]>('/approvals')
      .then((items) => setCount(items.length))
      // The badge is a convenience: when the API is unreachable the page
      // itself shows the error, so the badge just disappears.
      .catch(() => setCount(null));
  }, []);

  useEffect(load, [load, location.pathname]);
  useEffect(() => onApprovalsChanged(load), [load]);
  useEffect(() => {
    const timer = window.setInterval(load, 60_000);
    return () => window.clearInterval(timer);
  }, [load]);

  return count;
}

export function Layout() {
  const unauthorized = useSyncExternalStore(authStatus.subscribe, authStatus.isUnauthorized, authStatus.isUnauthorized);
  const pending = usePendingApprovals();

  return (
    <div className="layout">
      <aside className="sidebar">
        <div className="logo">
          Hype<span>Machine</span>
        </div>
        <nav>
          {NAV.map((item) => (
            <NavLink key={item.to} to={item.to} end={item.end}>
              <span>{item.label}</span>
              {item.badge === 'approvals' && pending != null && pending > 0 && (
                <span className="nav-badge" title={`${pending} item(s) waiting for review`}>
                  {pending > 99 ? '99+' : pending}
                </span>
              )}
            </NavLink>
          ))}
        </nav>
        <div className="sidebar-foot">Nothing publishes without your approval.</div>
      </aside>
      <main className="main">
        {unauthorized && (
          <div className="banner" role="alert">
            <strong>The API rejected your token (401).</strong> Nothing can load until it matches the
            API_TOKEN the API was started with. <Link to="/settings">Open Settings to fix it</Link>
          </div>
        )}
        <Outlet />
      </main>
    </div>
  );
}
