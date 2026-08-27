// Node's built-in fetch follows redirects transparently and only exposes the
// final URL — it throws away every intermediate hop. CLAUDE.md requires the
// full chain to be persisted, so we follow redirects manually instead.

import { fetchWithTimeout } from './fetchWithTimeout.js';

export interface RedirectHop {
  url: string;
  status: number;
}

export interface FetchResult {
  finalUrl: string;
  status: number;
  redirectChain: RedirectHop[];
  body: string;
  contentType: string | null;
}

const MAX_REDIRECTS = 20;

export async function fetchWithRedirects(
  startUrl: string,
  opts: { userAgent: string; timeoutMs: number }
): Promise<FetchResult> {
  const chain: RedirectHop[] = [];
  const seen = new Set<string>();
  let currentUrl = startUrl;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (seen.has(currentUrl)) break; // redirect loop
    seen.add(currentUrl);

    const res = await fetchWithTimeout(currentUrl, opts, { redirect: 'manual' });
    chain.push({ url: currentUrl, status: res.status });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) break; // redirect status with no Location: nothing to follow
      // Location headers are frequently relative — resolving against the
      // current URL is mandatory HTTP redirect handling (RFC 7231 §7.1.2),
      // not a canonicalisation policy choice.
      currentUrl = new URL(location, currentUrl).href;
      continue;
    }

    const contentType = res.headers.get('content-type');
    const body = await res.text();
    return { finalUrl: currentUrl, status: res.status, redirectChain: chain, body, contentType };
  }

  // Exhausted MAX_REDIRECTS or hit a loop without ever reaching a
  // non-redirect response.
  return { finalUrl: currentUrl, status: 0, redirectChain: chain, body: '', contentType: null };
}
