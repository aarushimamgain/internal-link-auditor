export interface DiscoveryContext {
  /** Origin of the site being audited, e.g. https://example.com */
  siteBaseUrl: string;
  userAgent: string;
  timeoutMs: number;
}

// Channel 1 (link graph) is implicit — it's derived from link_observations
// at analysis time, per CLAUDE.md's orphan formula, and is never written to
// discovery_events. This module only covers channels 2-6.
export type DiscoveryChannel =
  'xml_sitemap' | 'robots_sitemap' | 'html_sitemap' | 'rss_atom' | 'llms_txt';
