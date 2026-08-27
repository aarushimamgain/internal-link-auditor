import { fetchRobotsPolicy } from '../http/robots.js';
import { discoverFromSitemap } from './xmlSitemap.js';
import type { DiscoveryContext } from './types.js';

/** Channel 3: sitemaps that robots.txt actually points to via Sitemap:
 * directives — independent of channel 2's default-location guess, so a
 * sitemap at a non-default path only shows up here. */
export async function discoverRobotsSitemap(ctx: DiscoveryContext): Promise<string[]> {
  const policy = await fetchRobotsPolicy(ctx.siteBaseUrl, ctx.userAgent, ctx.timeoutMs);
  if (policy.sitemaps.length === 0) return [];

  const results = await Promise.all(
    policy.sitemaps.map((sitemapUrl) => discoverFromSitemap(sitemapUrl, ctx))
  );
  return results.flat();
}
