// The 6 ordered, cumulative canonicalisation policies from CLAUDE.md. Each
// exported P0-P5 constant is the independently-testable, versioned unit —
// never mutate one in place, add a new one instead.
//
// Internally, each policy is built by re-running the previous tier's rules
// on the raw URL rather than chaining opaque string transforms, so that
// e.g. stripping an index.html file (P2) still leaves the trailing-slash
// rule (P1) holding on the result. This keeps every policy's output a fixed
// point of itself (see the idempotency tests in policies.test.ts).

import type { PageContext, Policy, RedirectHop } from './types.js';

const UNRESERVED = /^[A-Za-z0-9\-._~]$/;
const INDEX_FILENAMES = new Set(['index.html', 'index.php', 'default.aspx']);
const TRACKING_KEYS = new Set(['fbclid', 'gclid', 'ref', 'source']);

/**
 * Parses `raw` as an absolute http(s) URL, treating a leading "//" as
 * protocol-relative (assumed https). Returns null for anything that isn't a
 * parseable http(s) URL — mailto/tel/javascript hrefs, fragment-only
 * references, and malformed strings all fall through to null, which every
 * policy treats as "return the input unchanged".
 */
function tryParseHttpUrl(raw: string): URL | null {
  const candidate = raw.startsWith('//') ? `https:${raw}` : raw;
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  return url;
}

/**
 * RFC 3986 §6.2.2.2 percent-encoding normalisation: uppercase the hex
 * digits of every percent-encoded triplet, and decode the ones that
 * represent an unreserved character (decoding a reserved character, e.g.
 * %2F, would change the string's structure, so those stay encoded).
 */
function normalizePercentEncoding(component: string): string {
  return component.replace(/%[0-9A-Fa-f]{2}/g, (match) => {
    const byte = Number.parseInt(match.slice(1), 16);
    const char = String.fromCharCode(byte);
    return UNRESERVED.test(char) ? char : `%${match.slice(1).toUpperCase()}`;
  });
}

function stripTrailingSlash(pathname: string): string {
  if (pathname.length > 1 && pathname.endsWith('/')) {
    return pathname.slice(0, -1);
  }
  return pathname;
}

function stripIndexFile(pathname: string): string {
  const segments = pathname.split('/');
  const last = segments[segments.length - 1];
  if (last && INDEX_FILENAMES.has(last.toLowerCase())) {
    segments[segments.length - 1] = '';
    return segments.join('/');
  }
  return pathname;
}

function isTrackingParam(key: string): boolean {
  const lower = key.toLowerCase();
  return lower.startsWith('utm_') || TRACKING_KEYS.has(lower);
}

/** Query pairs are kept as raw key/value strings — never re-encoded via
 * URLSearchParams, which would apply form-encoding (e.g. '+' for space) and
 * quietly diverge from the RFC-3986 percent-encoding P0 already applied. */
function parseQueryPairs(search: string): Array<[string, string]> {
  const raw = search.startsWith('?') ? search.slice(1) : search;
  if (raw === '') return [];
  return raw.split('&').map((pair): [string, string] => {
    const eq = pair.indexOf('=');
    return eq === -1 ? [pair, ''] : [pair.slice(0, eq), pair.slice(eq + 1)];
  });
}

function serializeQueryPairs(pairs: Array<[string, string]>): string {
  if (pairs.length === 0) return '';
  return '?' + pairs.map(([key, value]) => (value === '' ? key : `${key}=${value}`)).join('&');
}

function applyP0(raw: string): string {
  const url = tryParseHttpUrl(raw);
  if (!url) return raw;
  url.hash = '';
  url.pathname = normalizePercentEncoding(url.pathname);
  url.search = normalizePercentEncoding(url.search);
  return url.href;
}
 
function applyP1(raw: string): string {
  const p0 = applyP0(raw);
  const url = tryParseHttpUrl(p0);
  if (!url) return p0;
  url.pathname = stripTrailingSlash(url.pathname);
  return url.href;
}

function applyP2(raw: string): string {
  const p1 = applyP1(raw);
  const url = tryParseHttpUrl(p1);
  if (!url) return p1;
  url.pathname = stripTrailingSlash(stripIndexFile(url.pathname));
  return url.href;
}

function applyP3(raw: string): string {
  const p2 = applyP2(raw);
  const url = tryParseHttpUrl(p2);
  if (!url) return p2;
  const pairs = parseQueryPairs(url.search).filter(([key]) => !isTrackingParam(key));
  url.search = serializeQueryPairs(pairs);
  return url.href;
}

function applyP4(raw: string): string {
  const p3 = applyP3(raw);
  const url = tryParseHttpUrl(p3);
  if (!url) return p3;
  const pairs = parseQueryPairs(url.search).filter(([, value]) => value !== '');
  pairs.sort(([keyA], [keyB]) => (keyA < keyB ? -1 : keyA > keyB ? 1 : 0));
  url.search = serializeQueryPairs(pairs);
  return url.href;
}

/**
 * Walks the redirect chain to find the terminal URL. The chain's first hop
 * is expected to be the initial request (its url equals `raw`); if any
 * URL repeats, that's a redirect loop — bail out to `raw` itself rather
 * than loop forever or report a made-up destination.
 */
function resolveTerminalUrl(raw: string, chain?: RedirectHop[]): string {
  if (!chain || chain.length === 0) return raw;
  const seen = new Set<string>();
  let terminal = raw;
  for (const hop of chain) {
    if (seen.has(hop.url)) return raw;
    seen.add(hop.url);
    terminal = hop.url;
  }
  return terminal;
}

function applyP5(raw: string, ctx: PageContext): string {
  const terminal = resolveTerminalUrl(raw, ctx.redirectChain);
  const terminalUrl = tryParseHttpUrl(terminal);
  if (!terminalUrl) return applyP4(terminal);

  if (ctx.relCanonical) {
    try {
      const declared = new URL(ctx.relCanonical, terminal);
      const isHttp = declared.protocol === 'http:' || declared.protocol === 'https:';
      if (isHttp && declared.hostname === terminalUrl.hostname) {
        return applyP4(declared.href);
      }
      // Cross-domain declared canonical: ignored, per CLAUDE.md — fall
      // through to the terminal URL.
    } catch {
      // Malformed declared canonical: ignored, fall through.
    }
  }

  return applyP4(terminal);
}

export const P0: Policy = { id: 'P0', version: '1.0.0', apply: (raw) => applyP0(raw) };
export const P1: Policy = { id: 'P1', version: '1.0.0', apply: (raw) => applyP1(raw) };
export const P2: Policy = { id: 'P2', version: '1.0.0', apply: (raw) => applyP2(raw) };
export const P3: Policy = { id: 'P3', version: '1.0.0', apply: (raw) => applyP3(raw) };
export const P4: Policy = { id: 'P4', version: '1.0.0', apply: (raw) => applyP4(raw) };
export const P5: Policy = { id: 'P5', version: '1.0.0', apply: applyP5 };

export const POLICIES: readonly Policy[] = [P0, P1, P2, P3, P4, P5];
