import React, { ComponentType, lazy, LazyExoticComponent } from 'react';

const CHUNK_RELOAD_STORAGE_KEY = 'kiranasetu_chunk_reload_at';
const CHUNK_RELOAD_COOLDOWN_MS = 15_000;

export function isDynamicImportError(err: unknown): boolean {
  const name = err instanceof Error ? err.name : '';
  const msg =
    err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const combined = `${name} ${msg}`.toLowerCase();
  return (
    combined.includes('failed to fetch dynamically imported module') ||
    combined.includes('importing a module script failed') ||
    combined.includes('error loading dynamically imported module') ||
    combined.includes('chunkloaderror') ||
    combined.includes('loading chunk') ||
    combined.includes('unable to preload css')
  );
}

/**
 * Triggers at most one page reload within CHUNK_RELOAD_COOLDOWN_MS when a stale
 * chunk or interrupted Vite dev module fetch occurs, preventing infinite loops.
 */
export function triggerOneTimeChunkReload(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const raw = window.sessionStorage.getItem(CHUNK_RELOAD_STORAGE_KEY);
    const lastReloadAt = raw ? Number(raw) : 0;
    if (
      Number.isFinite(lastReloadAt) &&
      Date.now() - lastReloadAt < CHUNK_RELOAD_COOLDOWN_MS
    ) {
      return false;
    }
    window.sessionStorage.setItem(CHUNK_RELOAD_STORAGE_KEY, String(Date.now()));
  } catch {
    // Ignore sessionStorage restrictions in private browsing
  }
  window.location.reload();
  return true;
}

/**
 * Wraps React.lazy with automatic short retries for transient network / dev-server
 * hiccups and a safe one-time reload if a deployed bundle hash changed.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function lazyWithRetry<T extends ComponentType<any>>(
  importer: () => Promise<{ default: T }>
): LazyExoticComponent<T> {
  return lazy(async () => {
    const retryDelays = [250, 700];
    let lastError: unknown;

    for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
      try {
        return await importer();
      } catch (err) {
        lastError = err;
        if (!isDynamicImportError(err) || attempt === retryDelays.length) {
          break;
        }
        await new Promise((resolve) =>
          window.setTimeout(resolve, retryDelays[attempt])
        );
      }
    }

    if (isDynamicImportError(lastError) && triggerOneTimeChunkReload()) {
      // Keep Suspense fallback mounted briefly while browser reloads
      return new Promise<{ default: T }>(() => {});
    }

    throw lastError;
  });
}

// Re-export React type reference guard for tree-shaking clarity
export type _LazyComponentType<T extends ComponentType<unknown>> =
  React.LazyExoticComponent<T>;
