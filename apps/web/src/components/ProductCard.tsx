// Copyright (c) 2026 Raahil Kulshreshtha

import { Link } from 'react-router-dom';
import type { ProductListItem } from '../api';
import { formatUsd } from '../lib/format';
import { StatusBadge } from './util';

/** This month's AI spend of a product against its limit. */
export function BudgetBar({ spent, limit }: { spent: number; limit: number | null }) {
  if (limit == null) {
    return <div className="small muted">{formatUsd(spent)} spent this month, no limit set</div>;
  }
  const over = spent >= limit;
  return (
    <div>
      <div className="row-between small">
        <span className={over ? 'text-red' : 'muted'}>
          {formatUsd(spent)} of {formatUsd(limit)} this month
        </span>
        {over && <span className="text-red">Limit reached: generating is stopped</span>}
      </div>
      <div className="bar" style={{ marginTop: 4 }}>
        <div
          className={`bar-fill${over ? ' tone-red' : ''}`}
          style={{ width: `${Math.min(100, (spent / limit) * 100)}%` }}
        />
      </div>
    </div>
  );
}

export function ProductCard({ product }: { product: ProductListItem }) {
  return (
    <Link
      to={`/products/${product.id}`}
      className={`card card-link${product.status === 'ARCHIVED' ? ' dimmed' : ''}`}
    >
      <div className="row">
        <span className="card-title" style={{ margin: 0 }}>
          {product.name}
        </span>
        <StatusBadge status={product.status} />
        {product.pendingApprovals > 0 && (
          <span className="badge status-PENDING_APPROVAL">{product.pendingApprovals} to approve</span>
        )}
      </div>
      <p className="small clamp-3">{product.description || <span className="muted">No description yet.</span>}</p>
      <p className="small muted">
        {product.activeCampaignCount} of {product.campaignCount} campaign(s) active, {product.accountCount} account(s)
        {product.waitlistEnabled || product.signupCount > 0 ? `, ${product.signupCount} sign-up(s)` : ''}
      </p>
      <BudgetBar spent={product.spentThisMonthUsd} limit={product.monthlyBudgetUsd} />
    </Link>
  );
}
