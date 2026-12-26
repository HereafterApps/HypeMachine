// Copyright (c) 2026 Raahil Kulshreshtha

import { api, type ProductListItem } from '../api';
import { Field } from './Field';
import { useLoad } from './util';

/** "All products" select shared by the approvals, content and analytics filters. */
export function ProductFilter({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const products = useLoad(() => api.get<ProductListItem[]>('/products'));
  return (
    <Field label="Product" hint={products.error ? `Products could not be loaded: ${products.error}` : undefined}>
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">All products</option>
        {products.data?.map((product) => (
          <option key={product.id} value={product.id}>
            {product.name}
          </option>
        ))}
      </select>
    </Field>
  );
}
