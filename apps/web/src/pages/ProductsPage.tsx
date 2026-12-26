// Copyright (c) 2026 Raahil Kulshreshtha

import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, type ProductListItem } from '../api';
import { Check } from '../components/Field';
import { ProductCard } from '../components/ProductCard';
import { EmptyState, ErrorBox, Loading, useLoad } from '../components/util';

export function ProductsPage() {
  const { data: products, error, loading } = useLoad(() => api.get<ProductListItem[]>('/products'));
  const [showArchived, setShowArchived] = useState(false);
  const archived = products?.filter((product) => product.status === 'ARCHIVED').length ?? 0;
  const visible = products?.filter((product) => showArchived || product.status !== 'ARCHIVED') ?? [];

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Products</h1>
          <p className="page-sub">What you are promoting. Each product has its own campaigns, budget and accounts.</p>
        </div>
        <Link className="button" to="/products/new">
          New product
        </Link>
      </div>
      <ErrorBox message={error} />
      {loading && !products && <Loading />}
      {archived > 0 && (
        <Check checked={showArchived} onChange={setShowArchived}>
          Show {archived} archived product(s)
        </Check>
      )}
      <div className="grid">
        {visible.map((product) => (
          <ProductCard key={product.id} product={product} />
        ))}
      </div>
      {products && visible.length === 0 && (
        <EmptyState title="No products to show">
          <Link to="/products/new">Add a product</Link> with its facts and style, then create campaigns for it.
        </EmptyState>
      )}
    </>
  );
}
