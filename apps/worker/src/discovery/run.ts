import { discoveryEvents, type Database } from '@internal-link-auditor/db';
import { discoverXmlSitemap } from './xmlSitemap.js';
import { discoverRobotsSitemap } from './robotsSitemap.js';
import { discoverHtmlSitemap } from './htmlSitemap.js';
import { discoverRssAtom } from './rssAtom.js';
import { discoverLlmsTxt } from './llmsTxt.js';
import type { DiscoveryChannel, DiscoveryContext } from './types.js';

const CHANNELS: Array<{ id: DiscoveryChannel; run: (ctx: DiscoveryContext) => Promise<string[]> }> =
  [
    { id: 'xml_sitemap', run: discoverXmlSitemap },
    { id: 'robots_sitemap', run: discoverRobotsSitemap },
    { id: 'html_sitemap', run: discoverHtmlSitemap },
    { id: 'rss_atom', run: discoverRssAtom },
    { id: 'llms_txt', run: discoverLlmsTxt },
  ];

export type DiscoveryCounts = Record<DiscoveryChannel, number>;

/**
 * Runs discovery channels 2-6 against a site and writes every URL found to
 * discovery_events, tagged by channel. Channel 1 (link graph) is never
 * written here — it's derived from link_observations at analysis time.
 * A channel that errors contributes 0 rather than failing the whole run,
 * so one broken feed doesn't block the others.
 */
export async function runDiscovery(
  db: Database,
  crawlId: number,
  ctx: DiscoveryContext
): Promise<DiscoveryCounts> {
  const counts = {} as DiscoveryCounts;

  for (const channel of CHANNELS) {
    let urls: string[];
    try {
      urls = await channel.run(ctx);
    } catch {
      urls = [];
    }

    const uniqueUrls = [...new Set(urls)];
    if (uniqueUrls.length > 0) {
      await db
        .insert(discoveryEvents)
        .values(uniqueUrls.map((urlRaw) => ({ crawlId, urlRaw, channel: channel.id })));
    }
    counts[channel.id] = uniqueUrls.length;
  }

  return counts;
}
