import * as cheerio from 'cheerio';
import { fetchWithTimeout } from '../http/fetchWithTimeout.js';
import type { DiscoveryContext } from './types.js';

// Deliberately a simple heuristic, as CLAUDE.md names it: guess a handful of
// conventional HTML-sitemap paths and, on the first hit, take every link on
// that page. Could be extended to scan the homepage footer for a "sitemap"
// link, but that's a refinement, not a correctness requirement here.
const CANDIDATE_PATHS = ['/sitemap', '/sitemap.html', '/site-map', '/sitemap/', '/sitemap-html'];

/** Channel 4: HTML sitemap. */
export async function discoverHtmlSitemap(ctx: DiscoveryContext): Promise<string[]> {
  for (const path of CANDIDATE_PATHS) {
    const pageUrl = new URL(path, ctx.siteBaseUrl).href;
    try {
      const res = await fetchWithTimeout(pageUrl, ctx);
      if (!res.ok) continue;
      const contentType = res.headers.get('content-type') ?? '';
      if (!contentType.includes('html')) continue;

      const html = await res.text();
      const $ = cheerio.load(html);
      const links = $('a[href]')
        .map((_, el) => $(el).attr('href'))
        .get()
        .filter((href): href is string => !!href)
        .map((href) => {
          try {
            return new URL(href, pageUrl).href;
          } catch {
            return null;
          }
        })
        .filter((href): href is string => href !== null && href.startsWith('http'));

      if (links.length > 0) return links;
    } catch {
      continue;
    }
  }
  return [];
}
