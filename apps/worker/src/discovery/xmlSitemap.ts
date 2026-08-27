import * as cheerio from 'cheerio';
import { fetchWithTimeout } from '../http/fetchWithTimeout.js';
import type { DiscoveryContext } from './types.js';

const MAX_SITEMAPS = 50;
const MAX_DEPTH = 5;

/**
 * Fetches a sitemap URL and, if it's a <sitemapindex>, recurses into its
 * child <sitemap> entries (bounded by MAX_DEPTH/MAX_SITEMAPS so a
 * misconfigured index can't turn into an unbounded crawl of its own).
 * Returns every <url><loc> found across the whole tree.
 */
export async function discoverFromSitemap(
  sitemapUrl: string,
  ctx: DiscoveryContext,
  seen: Set<string> = new Set(),
  depth = 0
): Promise<string[]> {
  if (depth > MAX_DEPTH || seen.has(sitemapUrl) || seen.size >= MAX_SITEMAPS) return [];
  seen.add(sitemapUrl);

  let xml: string;
  try {
    const res = await fetchWithTimeout(sitemapUrl, ctx);
    if (!res.ok) return [];
    xml = await res.text();
  } catch {
    return [];
  }

  const $ = cheerio.load(xml, { xmlMode: true });
  const sitemapLocs = $('sitemapindex > sitemap > loc')
    .map((_, el) => $(el).text().trim())
    .get()
    .filter(Boolean);
  const urlLocs = $('urlset > url > loc')
    .map((_, el) => $(el).text().trim())
    .get()
    .filter(Boolean);

  const nested = await Promise.all(
    sitemapLocs.map((loc) => discoverFromSitemap(loc, ctx, seen, depth + 1))
  );

  return [...urlLocs, ...nested.flat()];
}

/** Channel 2: the conventional default sitemap location, guessed without
 * consulting robots.txt (that's channel 3, kept deliberately independent so
 * their marginal yields can be compared). */
export async function discoverXmlSitemap(ctx: DiscoveryContext): Promise<string[]> {
  return discoverFromSitemap(new URL('/sitemap.xml', ctx.siteBaseUrl).href, ctx);
}
