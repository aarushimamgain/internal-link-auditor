import type { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import { crawlJobId, type CrawlConfig, type CrawlJobData } from '@internal-link-auditor/core';
import { reserveBudget } from '../queue.js';
import type { ExtractedLink } from '../extract/links.js';

export interface EnqueueResult {
  enqueued: number;
}

/**
 * Enqueues a fetch job for every newly-discovered, same-host, http(s) link
 * target, subject to the crawl's page budget. This is the only place a
 * "should we crawl this" policy decision gets made — the link itself was
 * already recorded verbatim by persistPage() regardless of this decision.
 *
 * Relies on BullMQ's jobId de-duplication (crawlJobId) to skip URLs already
 * queued within this run; crawlControl.resumeCrawl() is the authority that
 * reconciles against Postgres for a crash-recovered resume, where the queue
 * itself may have been lost.
 */
export async function enqueueDiscoveredLinks(
  queue: Queue<CrawlJobData>,
  redis: Redis,
  crawlId: number,
  siteId: number,
  config: CrawlConfig,
  links: ExtractedLink[]
): Promise<EnqueueResult> {
  const targets = new Set<string>();

  for (const link of links) {
    if (!link.resolvedUrl) continue;
    let parsed: URL;
    try {
      parsed = new URL(link.resolvedUrl);
    } catch {
      continue;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
    if (parsed.host !== config.seedHost) continue; // stay within the audited site
    targets.add(parsed.href);
  }

  let enqueued = 0;
  for (const url of targets) {
    const withinBudget = await reserveBudget(redis, crawlId, config.maxPages);
    if (!withinBudget) break;
    await queue.add(
      'fetch',
      { crawlId, siteId, url, config },
      {
        jobId: crawlJobId(crawlId, url),
        attempts: config.retryAttempts,
        backoff: { type: 'exponential', delay: 2000 },
      }
    );
    enqueued += 1;
  }

  return { enqueued };
}
