// Copyright (c) 2026 Raahil Kulshreshtha

import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, type Product } from '../api';
import { ProductFields, productFormProblem, productPayload, productToForm } from '../components/ProductFields';
import { ErrorBox, useAction } from '../components/util';

export function NewProductPage() {
  const navigate = useNavigate();
  const [form, setForm] = useState(() => productToForm());
  const save = useAction();

  const submit = async () => {
    const problem = productFormProblem(form);
    if (problem) {
      save.setError(problem);
      return;
    }
    const result = await save.run(() => api.post<Product>('/products', productPayload(form)));
    if (result.ok) navigate(`/products/${result.value.id}`);
  };

  return (
    <>
      <div className="page-head">
        <div>
          <div className="crumbs">
            <Link to="/products">Products</Link>
          </div>
          <h1>New product</h1>
          <p className="page-sub">Only the name is needed now. You can fill in the rest later.</p>
        </div>
      </div>
      <div className="card stack" style={{ maxWidth: 860 }}>
        <ProductFields form={form} onChange={(patch) => setForm((current) => ({ ...current, ...patch }))} />
        <ErrorBox message={save.error} />
        <div>
          <button type="button" disabled={save.busy} onClick={submit}>
            {save.busy ? 'Creating...' : 'Create product'}
          </button>
        </div>
      </div>
    </>
  );
}
