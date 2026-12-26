// Copyright (c) 2026 Raahil Kulshreshtha

import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, type PersonaListItem, type ProductListItem, type PublicAccount } from '../api';
import { AccountRow, AccountsPanel } from '../components/AccountsPanel';
import { Field } from '../components/Field';
import { ErrorBox, Loading, useLoad } from '../components/util';

/** Every linked account in one place: link it once, then choose which products may use it. */
export function AccountsPage() {
  const accounts = useLoad(() => api.get<PublicAccount[]>('/accounts'));
  const products = useLoad(() => api.get<ProductListItem[]>('/products'));
  const personas = useLoad(() => api.get<PersonaListItem[]>('/personas'));
  const [chosen, setChosen] = useState('');
  const choices = personas.data?.filter((persona) => persona.status !== 'ARCHIVED') ?? [];
  const personaId = chosen || (choices[0]?.id ?? '');

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Accounts</h1>
          <p className="page-sub">
            Link an account once, then tick the products that may post to it. A product never posts to an account you
            did not tick.
          </p>
        </div>
        <button type="button" className="secondary" onClick={accounts.reload} disabled={accounts.loading}>
          Refresh
        </button>
      </div>
      <ErrorBox message={accounts.error ?? products.error ?? personas.error} />
      {accounts.loading && !accounts.data && <Loading />}
      {accounts.data && (
        <div className="card">
          <div className="card-title">Linked accounts ({accounts.data.length})</div>
          {accounts.data.length === 0 && <p className="muted small">None yet. Link the first one below.</p>}
          {accounts.data.map((account) => (
            <AccountRow
              key={account.id}
              account={account}
              products={products.data ?? []}
              showOwner
              onChanged={accounts.refresh}
            />
          ))}
        </div>
      )}

      <h2>Link an account</h2>
      {personas.data && choices.length === 0 ? (
        <p>
          Accounts belong to a persona. <Link to="/personas/new">Create a persona first</Link>.
        </p>
      ) : (
        <Field label="Persona that posts there">
          <select value={personaId} onChange={(e) => setChosen(e.target.value)}>
            {choices.map((persona) => (
              <option key={persona.id} value={persona.id}>
                {persona.name}
              </option>
            ))}
          </select>
        </Field>
      )}
      {personaId && (
        <div style={{ marginTop: 16 }}>
          <AccountsPanel key={personaId} personaId={personaId} linkOnly onChanged={accounts.refresh} />
        </div>
      )}
    </>
  );
}
