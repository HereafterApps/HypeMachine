// Copyright (c) 2026 Raahil Kulshreshtha
//
// Publishing providers (product-plan 16.5 / 7.6):
// - manual export: always available, writes a bundle for hand upload;
// - YouTube, X, LinkedIn, Instagram Reels: real API transports plus OAuth helpers;
// - Telegram, Discord: the operator's own channels (bot token / webhook);
// - TikTok, Facebook, Threads, WhatsApp: manual export only.

export * from './types.js';
export * from './errors.js';
export * from './manual-export.js';
export * from './youtube.js';
export * from './x.js';
export * from './linkedin.js';
export * from './instagram.js';
export * from './channels.js';
export * from './slots.js';
export * from './oauth.js';
export * from './registry.js';
