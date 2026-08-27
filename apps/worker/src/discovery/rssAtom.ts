import * as cheerio from 'cheerio';
import { fetchWithTimeout } from '../http/fetchWithTimeout.js';
import type { DiscoveryContext } from './types.js';

const FALLBACK_PATHS = ['/feed', '/rss.xml', '/atom.xml', '/feed.xml', '/index.xml'];

async function findFeedUrls(ctx: DiscoveryContext): Promise<Set<string>> {
  const feedUrls = new Set<string>();

  try {
    const res = await fetchWithTimeout(ctx.siteBaseUrl, ctx);
    if (res.ok) {
      const html = await res.text();
      const $ = cheerio.load(html);
      $('link[rel="alternate"]').each((_, el) => {
        const type = $(el).attr('type') ?? '';
        const href = $(el).attr('href');
        if (!href || !(type.includes('rss') || type.includes('atom'))) return;
        try {
          feedUrls.add(new URL(href, ctx.siteBaseUrl).href);
        } catch {
          // ignore malformed href
        }
      });
    }
  } catch {
    // fall through to guessed paths
  }

  if (feedUrls.size === 0) {
    for (const path of FALLBACK_PATHS) {
      feedUrls.add(new URL(path, ctx.siteBaseUrl).href);
    }
  }

  return feedUrls;
}

/** Channel 5: RSS/Atom. Prefers <link rel="alternate"> declarations on the
 * homepage (reliable) over guessed conventional paths (fallback only). */
export async function discoverRssAtom(ctx: DiscoveryContext): Promise<string[]> {
  const feedUrls = await findFeedUrls(ctx);
  const results: string[] = [];

  for (const feedUrl of feedUrls) {
    try {
      const res = await fetchWithTimeout(feedUrl, ctx);
      if (!res.ok) continue;
      const xml = await res.text();
      const $ = cheerio.load(xml, { xmlMode: true });

      const rssLinks = $('item > link')
        .map((_, el) => $(el).text().trim())
        .get()
        .filter(Boolean);
      const atomLinks = $('entry > link')
        .map((_, el) => $(el).attr('href'))
        .get()
        .filter((href): href is string => !!href);

      results.push(...rssLinks, ...atomLinks);
    } catch {
      continue;
    }
  }

  return results;
}
