// Copyright (c) 2026 Raahil Kulshreshtha

import type { Product } from '../api';
import { joinLines, splitLines } from '../lib/format';
import { Field } from './Field';

export interface ProductForm {
  name: string;
  description: string;
  url: string;
  targetAudience: string;
  mainMessage: string;
  brandVoice: string;
  /** The next three hold one entry per line. */
  facts: string;
  bannedClaims: string;
  bannedTopics: string;
  /** Empty means no limit. */
  monthlyBudgetUsd: string;
}

export function productToForm(product?: Product): ProductForm {
  return {
    name: product?.name ?? '',
    description: product?.description ?? '',
    url: product?.url ?? '',
    targetAudience: product?.targetAudience ?? '',
    mainMessage: product?.mainMessage ?? '',
    brandVoice: product?.brandVoice ?? '',
    facts: joinLines(product?.facts),
    bannedClaims: joinLines(product?.bannedClaims),
    bannedTopics: joinLines(product?.bannedTopics),
    monthlyBudgetUsd: product?.monthlyBudgetUsd != null ? String(product.monthlyBudgetUsd) : '',
  };
}

export function productFormProblem(form: ProductForm): string | null {
  if (!form.name.trim()) return 'Give the product a name.';
  if (form.url.trim() && !/^https?:\/\/\S+$/i.test(form.url.trim())) {
    return 'The web address must start with http:// or https://';
  }
  if (form.monthlyBudgetUsd.trim() && !(Number(form.monthlyBudgetUsd) > 0)) {
    return 'The monthly budget must be a number above 0, or empty for no limit.';
  }
  return null;
}

export function productPayload(form: ProductForm) {
  return {
    name: form.name.trim(),
    description: form.description.trim(),
    url: form.url,
    targetAudience: form.targetAudience,
    mainMessage: form.mainMessage,
    brandVoice: form.brandVoice,
    facts: splitLines(form.facts),
    bannedClaims: splitLines(form.bannedClaims),
    bannedTopics: splitLines(form.bannedTopics),
    monthlyBudgetUsd: form.monthlyBudgetUsd.trim() ? Number(form.monthlyBudgetUsd) : null,
  };
}

/** Everything a product shares with its campaigns. */
export function ProductFields({
  form,
  onChange,
}: {
  form: ProductForm;
  onChange: (patch: Partial<ProductForm>) => void;
}) {
  return (
    <>
      <div className="form-row">
        <Field label="Product name" required style={{ flex: 1 }}>
          <input value={form.name} onChange={(e) => onChange({ name: e.target.value })} />
        </Field>
        <Field label="Web address" style={{ flex: 1 }}>
          <input value={form.url} onChange={(e) => onChange({ url: e.target.value })} placeholder="https://" />
        </Field>
      </div>
      <Field label="What it is">
        <textarea rows={2} value={form.description} onChange={(e) => onChange({ description: e.target.value })} />
      </Field>
      <Field label="Who it is for">
        <input value={form.targetAudience} onChange={(e) => onChange({ targetAudience: e.target.value })} />
      </Field>
      <Field label="Main message" hint="The one idea people should remember.">
        <input value={form.mainMessage} onChange={(e) => onChange({ mainMessage: e.target.value })} />
      </Field>
      <Field label="Brand voice" hint="How posts for this product should sound, for example calm, dry, no slang.">
        <textarea rows={2} value={form.brandVoice} onChange={(e) => onChange({ brandVoice: e.target.value })} />
      </Field>
      <Field label="True facts" hint="One per line. Posts may use these as claims.">
        <textarea rows={3} value={form.facts} onChange={(e) => onChange({ facts: e.target.value })} />
      </Field>
      <div className="form-row">
        <Field label="Never claim" hint="One per line. Applies to every campaign." style={{ flex: 1 }}>
          <textarea rows={3} value={form.bannedClaims} onChange={(e) => onChange({ bannedClaims: e.target.value })} />
        </Field>
        <Field label="Never talk about" hint="One per line. Applies to every campaign." style={{ flex: 1 }}>
          <textarea rows={3} value={form.bannedTopics} onChange={(e) => onChange({ bannedTopics: e.target.value })} />
        </Field>
      </div>
      <Field
        label="Monthly AI budget (USD)"
        hint="Empty means no limit. Generating stops when it is reached; the item that crosses it still finishes. Counted per calendar month (UTC)."
      >
        <input
          type="number"
          min={0}
          step="any"
          value={form.monthlyBudgetUsd}
          onChange={(e) => onChange({ monthlyBudgetUsd: e.target.value })}
        />
      </Field>
    </>
  );
}
