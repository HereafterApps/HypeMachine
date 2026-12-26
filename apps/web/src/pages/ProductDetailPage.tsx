// Copyright (c) 2026 Raahil Kulshreshtha

import { useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { api, type Product, type ProductDetail, type ProductListItem, type WaitlistSignup } from '../api';
import { AccountRow } from '../components/AccountsPanel';
import { Stat } from '../components/AnalyticsView';
import { CampaignCard } from '../components/CampaignCard';
import { ConfirmButton } from '../components/ConfirmButton';
import { Check, Field } from '../components/Field';
import { BudgetBar } from '../components/ProductCard';
import { ProductFields, productFormProblem, productPayload, productToForm } from '../components/ProductFields';
import { Tabs } from '../components/Tabs';
import { EmptyState, ErrorBox, Loading, OkBox, StatusBadge, useAction, useLoad } from '../components/util';
import { formatDateTime, isHttpUrl } from '../lib/format';

const TABS = ['campaigns', 'details', 'accounts', 'waitlist'] as const;
type TabKey = (typeof TABS)[number];

export function ProductDetailPage() {
  const { id } = useParams<{ id: string }>();
  return <ProductView key={id} id={id ?? ''} />;
}

function DetailsTab({ product, onSaved }: { product: ProductDetail; onSaved: () => void }) {
  const [form, setForm] = useState(() => productToForm(product));
  const save = useAction();

  const submit = async () => {
    const problem = productFormProblem(form);
    if (problem) {
      save.setError(problem);
      return;
    }
    const result = await save.run(
      () => api.patch<Product>(`/products/${product.id}`, productPayload(form)),
      'Product saved. New drafts use it from now on.',
    );
    if (result.ok) onSaved();
  };

  return (
    <div className="card stack" style={{ maxWidth: 860 }}>
      <ProductFields form={form} onChange={(patch) => setForm((current) => ({ ...current, ...patch }))} />
      <ErrorBox message={save.error} />
      <OkBox message={save.ok} />
      <div className="row">
        <button type="button" disabled={save.busy} onClick={submit}>
          {save.busy ? 'Saving...' : 'Save changes'}
        </button>
        <button type="button" className="secondary" disabled={save.busy} onClick={() => setForm(productToForm(product))}>
          Discard changes
        </button>
      </div>
    </div>
  );
}

function AccountsTab({ product, onChanged }: { product: ProductDetail; onChanged: () => void }) {
  const products = useLoad(() => api.get<ProductListItem[]>('/products'));
  return (
    <div className="card">
      <div className="row-between">
        <span className="card-title">Accounts {product.name} may post to</span>
        <Link to="/accounts">Link or allow another account</Link>
      </div>
      <ErrorBox message={products.error} />
      {product.accounts.length === 0 && (
        <p className="muted small">None yet. Approved posts are exported for you to upload by hand.</p>
      )}
      {product.accounts.map((account) => (
        <AccountRow
          key={account.id}
          account={account}
          products={products.data ?? []}
          showOwner
          onChanged={onChanged}
        />
      ))}
    </div>
  );
}

function WaitlistTab({ product, onChanged }: { product: ProductDetail; onChanged: () => void }) {
  const signups = useLoad(() => api.get<WaitlistSignup[]>(`/products/${product.id}/signups`), [product.id]);
  const [headline, setHeadline] = useState(product.waitlistHeadline ?? '');
  const action = useAction();
  // Only this computer can open a localhost address.
  const localOnly = /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/)/.test(product.waitlistUrl);

  const save = async (patch: Partial<Product>, message: string) => {
    const result = await action.run(() => api.patch<Product>(`/products/${product.id}`, patch), message);
    if (result.ok) onChanged();
  };
  const download = () =>
    action.run(async () => {
      const url = URL.createObjectURL(await api.blob(`/products/${product.id}/signups.csv`));
      const link = document.createElement('a');
      link.href = url;
      link.download = `${product.slug}-waitlist.csv`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    });
  const remove = async (signup: WaitlistSignup) => {
    const result = await action.run(
      () => api.del<{ deleted: boolean }>(`/products/${product.id}/signups/${signup.id}`),
      'Sign-up deleted.',
    );
    if (result.ok) {
      signups.refresh();
      onChanged();
    }
  };

  return (
    <>
      <div className="card stack">
        <Check
          checked={product.waitlistEnabled}
          disabled={action.busy}
          onChange={(waitlistEnabled) =>
            void save({ waitlistEnabled }, waitlistEnabled ? 'The sign-up page is on.' : 'The sign-up page is off.')
          }
        >
          Show a sign-up page for {product.name}
        </Check>
        {product.waitlistEnabled && (
          <div className="small">
            Page address:{' '}
            <a className="mono" href={product.waitlistUrl} target="_blank" rel="noreferrer">
              {product.waitlistUrl}
            </a>
          </div>
        )}
        {product.waitlistEnabled && localOnly && (
          <div className="warnbox">
            This page only opens on this computer. HypeMachine has to be hosted online before other people can sign up.
          </div>
        )}
        <Field label="Headline" hint="Empty shows a default line with the product name.">
          <input value={headline} onChange={(e) => setHeadline(e.target.value)} />
        </Field>
        <div>
          <button
            type="button"
            className="secondary"
            disabled={action.busy}
            onClick={() => void save({ waitlistHeadline: headline }, 'Headline saved.')}
          >
            Save headline
          </button>
        </div>
        <ErrorBox message={action.error} />
        <OkBox message={action.ok} />
      </div>
      <div className="row-between">
        <h2>Sign-ups ({product.signupCount})</h2>
        <button type="button" className="secondary" disabled={product.signupCount === 0} onClick={() => void download()}>
          Download as CSV
        </button>
      </div>
      <p className="note" style={{ marginTop: 0 }}>
        HypeMachine only collects these addresses. It does not send email.
        {product.signupCount > 500 && ' The newest 500 are shown; the CSV has all of them.'}
      </p>
      <ErrorBox message={signups.error} />
      {signups.loading && !signups.data && <Loading />}
      {signups.data?.length === 0 && <p className="muted small">Nobody has signed up yet.</p>}
      {signups.data?.map((signup) => (
        <div key={signup.id} className="list-row">
          <span className="grow">{signup.email}</span>
          <span className="small muted">{formatDateTime(signup.createdAt)}</span>
          <ConfirmButton
            label="Delete"
            confirmLabel="Yes, delete"
            message={`Delete ${signup.email}? This cannot be undone.`}
            disabled={action.busy}
            onConfirm={() => remove(signup)}
          />
        </div>
      ))}
    </>
  );
}

function ProductView({ id }: { id: string }) {
  const [params, setParams] = useSearchParams();
  const requested = params.get('tab');
  const tab: TabKey = (TABS as readonly string[]).includes(requested ?? '') ? (requested as TabKey) : 'campaigns';
  const { data: product, error, loading, refresh } = useLoad(() => api.get<ProductDetail>(`/products/${id}`), [id]);
  const status = useAction();

  const setStatus = async (next: 'ACTIVE' | 'PAUSED' | 'ARCHIVED', message: string) => {
    const result = await status.run(() => api.patch<Product>(`/products/${id}`, { status: next }), message);
    if (result.ok) refresh();
  };

  if (!product) {
    return (
      <>
        <div className="page-head">
          <h1>Product</h1>
          <Link to="/products">Back to products</Link>
        </div>
        {loading && <Loading />}
        <ErrorBox message={error === 'Not found' ? 'This product does not exist.' : error} />
      </>
    );
  }

  const campaigns = product.campaigns.filter((campaign) => campaign.status !== 'ARCHIVED');
  const pending = product.campaigns.reduce((sum, campaign) => sum + campaign.generatedContent.length, 0);
  const query = `productId=${encodeURIComponent(id)}`;

  return (
    <>
      <div className="page-head">
        <div>
          <div className="crumbs">
            <Link to="/products">Products</Link>
          </div>
          <h1>{product.name}</h1>
          <div className="row small" style={{ marginTop: 6 }}>
            <StatusBadge status={product.status} />
            {isHttpUrl(product.url) && (
              <a href={product.url ?? undefined} target="_blank" rel="noreferrer">
                {product.url}
              </a>
            )}
          </div>
        </div>
        <div className="row head-actions">
          {product.status === 'ACTIVE' ? (
            <button
              type="button"
              className="secondary"
              disabled={status.busy}
              onClick={() => setStatus('PAUSED', 'Product paused.')}
            >
              Pause
            </button>
          ) : (
            <button type="button" disabled={status.busy} onClick={() => setStatus('ACTIVE', 'Product is active.')}>
              {product.status === 'PAUSED' ? 'Resume' : 'Restore'}
            </button>
          )}
          {product.status !== 'ARCHIVED' && (
            <ConfirmButton
              label="Archive"
              confirmLabel="Yes, archive"
              message="Archive this product? Its campaigns stop generating; nothing is deleted."
              disabled={status.busy}
              onConfirm={() => setStatus('ARCHIVED', 'Product archived.')}
            />
          )}
        </div>
      </div>
      {product.status !== 'ACTIVE' && (
        <div className="warnbox">Nothing is generated for this product until it is active again.</div>
      )}
      <ErrorBox message={error ?? status.error} />
      <OkBox message={status.ok} />

      <div className="stat-grid">
        <Stat
          value={pending}
          label="Waiting for you"
          to={`/approvals?${query}`}
          tone={pending > 0 ? 'amber' : undefined}
        />
        <Stat value={campaigns.length} label="Campaigns" />
        <Stat value={product.accounts.length} label="Accounts" />
        <Stat value={product.signupCount} label="Sign-ups" />
      </div>
      <div className="card">
        <BudgetBar spent={product.spentThisMonthUsd} limit={product.monthlyBudgetUsd} />
        <div className="row small" style={{ marginTop: 8 }}>
          <Link to={`/content?${query}`}>All posts</Link>
          <Link to={`/analytics?${query}`}>Results</Link>
        </div>
      </div>

      <Tabs
        tabs={[
          { key: 'campaigns', label: 'Campaigns', count: campaigns.length },
          { key: 'details', label: 'Facts, voice and budget' },
          { key: 'accounts', label: 'Accounts', count: product.accounts.length },
          { key: 'waitlist', label: 'Waitlist', count: product.signupCount },
        ]}
        active={tab}
        onChange={(key) => setParams(key === 'campaigns' ? {} : { tab: key }, { replace: true })}
      />

      {tab === 'campaigns' && (
        <>
          <p>
            <Link className="button" to={`/campaigns/new?${query}`}>
              New campaign for {product.name}
            </Link>
          </p>
          {campaigns.length === 0 && (
            <EmptyState title="No campaigns yet">A campaign is one push for this product, with its own goal and dates.</EmptyState>
          )}
          <div className="grid">
            {campaigns.map((campaign) => (
              <CampaignCard key={campaign.id} campaign={campaign} />
            ))}
          </div>
        </>
      )}
      {tab === 'details' && <DetailsTab product={product} onSaved={refresh} />}
      {tab === 'accounts' && <AccountsTab product={product} onChanged={refresh} />}
      {tab === 'waitlist' && <WaitlistTab product={product} onChanged={refresh} />}
    </>
  );
}
