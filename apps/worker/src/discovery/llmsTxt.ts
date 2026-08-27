import { fetchWithTimeout } from '../http/fetchWithTimeout.js';
import type { DiscoveryContext } from './types.js';

const MARKDOWN_LINK = /\[([^\]]*)\]\(([^)\s]+)\)/g;

/** Channel 6: llms.txt — a plain markdown file of `[title](url)` links. */
export async function discoverLlmsTxt(ctx: DiscoveryContext): Promise<string[]> {
  const url = new URL('/llms.txt', ctx.siteBaseUrl).href;
  try {
    const res = await fetchWithTimeout(url, ctx);
    if (!res.ok) return [];
    const text = await res.text();

    const hrefs: string[] = [];
    for (const match of text.matchAll(MARKDOWN_LINK)) {
      const href = match[2];
      if (!href) continue;
      try {
        hrefs.push(new URL(href, ctx.siteBaseUrl).href);
      } catch {
        // ignore malformed link target
      }
    }
    return hrefs;
  } catch {
    return [];
  }
}
