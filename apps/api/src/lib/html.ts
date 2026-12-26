// Copyright (c) 2026 Raahil Kulshreshtha

/** Minimal HTML escaping for the few pages this API renders itself. */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}
