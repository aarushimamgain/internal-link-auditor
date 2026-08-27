import type { Job, Queue } from 'bullmq';
import * as cheerio from 'cheerio';
import type { Redis } from 'ioredis';
import type { Database } from '@internal-link-auditor/db';
import type { CrawlJobData } from '@internal-link-auditor/core';
import { fetchWithRedirects } from './http/fetchWithRedirects.js';
import { HostRateLimiter } from './http/rateLimiter.js';
import { RobotsCache } from './http/robots.js';
import { extractLinks } from './extract/links.js';
import { extractPage } from './extract/page.js';
import { persistPage } from './pipeline/persist.js';
import { enqueueDiscoveredLinks } from './pipeline/enqueueDiscovered.js';

export interface ProcessorDeps {
  db: Database;
  redis: Redis;
  queue: Queue<CrawlJobData>;
  rateLimiter: HostRateLimiter;
  robotsCache: RobotsCache;
}

export type ProcessorOutcome =
  | { skipped: 'robots-disallowed' }
  | { pageObservationId: number; linkCount: number; enqueued: number };

/**
 * The BullMQ pipeline for one URL: fetch -> parse -> persist ->
 * enqueue-discovered. Timeout and retry-with-backoff are handled by BullMQ
 * itself (job `attempts` + `backoff`, set when the job is added) — a thrown
 * error here simply fails the attempt and lets BullMQ reschedule it.
 */
export async function processCrawlJob(
  job: Job<CrawlJobData>,
  deps: ProcessorDeps
): Promise<ProcessorOutcome> {
  const { crawlId, siteId, url, config } = job.data;
  const target = new URL(url);
  const origin = `${target.protocol}//${target.host}`;

  const robots = await deps.robotsCache.get(origin, config.userAgent, config.requestTimeoutMs);
  if (!robots.isAllowed(target.pathname + target.search)) {
    return { skipped: 'robots-disallowed' };
  }
  if (robots.crawlDelaySeconds !== undefined) {
    deps.rateLimiter.setCrawlDelay(target.host, robots.crawlDelaySeconds * 1000);
  }

  // fetch
  const release = await deps.rateLimiter.acquire(
    target.host,
    config.minDelayMs,
    config.concurrencyPerHost
  );
  let fetchResult;
  try {
    fetchResult = await fetchWithRedirects(url, {
      userAgent: config.userAgent,
      timeoutMs: config.requestTimeoutMs,
    });
  } finally {
    release();
  }

  // parse
  const $ = cheerio.load(fetchResult.body);
  const links = extractLinks($, fetchResult.finalUrl);
  const resolvedTargets = links.map((l) => l.resolvedUrl).filter((u): u is string => u !== null);
  const pageExtract = extractPage($, fetchResult.body, resolvedTargets);

  // persist
  const { pageObservationId } = await persistPage(
    deps.db,
    crawlId,
    url,
    fetchResult,
    pageExtract,
    links
  );

  // enqueue-discovered
  const { enqueued } = await enqueueDiscoveredLinks(
    deps.queue,
    deps.redis,
    crawlId,
    siteId,
    config,
    links
  );

  return { pageObservationId, linkCount: links.length, enqueued };
}
