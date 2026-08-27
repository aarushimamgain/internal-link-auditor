// The contract shared between apps/api (which enqueues crawl jobs) and
// apps/worker (which processes them) — kept here, not duplicated in both
// apps, so the queue name and job shape can't silently drift between them.

export const CRAWL_QUEUE_NAME = 'crawl';

export interface CrawlConfig {
  userAgent: string;
  minDelayMs: number;
  maxPages: number;
  concurrencyPerHost: number;
  requestTimeoutMs: number;
  retryAttempts: number;
  /** Host of the crawl's seed URL — the frontier is restricted to this host. */
  seedHost: string;
}

export const DEFAULT_CRAWL_CONFIG: Omit<CrawlConfig, 'seedHost'> = {
  userAgent: 'InternalLinkAuditor/0.1 (+https://github.com/aarushimamgain/internal-link-auditor)',
  minDelayMs: 500,
  maxPages: 500,
  concurrencyPerHost: 2,
  requestTimeoutMs: 10_000,
  retryAttempts: 3,
};

export interface CrawlJobData {
  crawlId: number;
  siteId: number;
  /** Absolute URL to fetch for this job. */
  url: string;
  config: CrawlConfig;
}
