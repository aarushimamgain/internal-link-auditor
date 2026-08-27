import type { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import { eq } from 'drizzle-orm';
import { 
  crawls,
  linkObservations,
  pageObservations,
  type Database,
} from '@internal-link-auditor/db';
import { crawlJobId, type CrawlConfig, type CrawlJobData } from '@internal-link-auditor/core';
import { reserveBudget } from './queue.js';

export interface StartCrawlParams {
  siteId: number;
  seedUrl: string;
  config: CrawlConfig;
}

export async function startCrawl(
  db: Database,
  redis: Redis,
  queue: Queue<CrawlJobData>,
  params: StartCrawlParams
): Promise<{ crawlId: number }> {
  const [crawl] = await db
    .insert(crawls)
    .values({
      siteId: params.siteId,
      status: 'running',
      config: params.config,
      startedAt: new Date(),
    })
    .returning();
  if (!crawl) throw new Error('Insert into crawls returned no row.');

  await resumeCrawl(db, redis, queue, {
    crawlId: crawl.id,
    siteId: params.siteId,
    seedUrl: params.seedUrl,
    config: params.config,
  });

  return { crawlId: crawl.id };
}

export interface ResumeCrawlParams {
  crawlId: number;
  siteId: number;
  seedUrl: string;
  config: CrawlConfig;
}

/**
 * Recomputes the frontier from Postgres — the durable source of truth —
 * rather than trusting whatever's left in the BullMQ queue, so a crawl can
 * be resumed even after Redis state is lost. Frontier = URLs seen as a link
 * target within this crawl, minus URLs already fetched (page_observations),
 * plus the seed URL if it hasn't been fetched yet.
 */
export async function resumeCrawl(
  db: Database,
  redis: Redis,
  queue: Queue<CrawlJobData>,
  params: ResumeCrawlParams
): Promise<{ enqueued: number }> {
  const { crawlId, siteId, seedUrl, config } = params;

  const visitedRows = await db
    .select({ url: pageObservations.urlRaw })
    .from(pageObservations)
    .where(eq(pageObservations.crawlId, crawlId));
  const visited = new Set(visitedRows.map((r) => r.url));

  const discoveredRows = await db
    .select({ url: linkObservations.resolvedUrl })
    .from(linkObservations)
    .where(eq(linkObservations.crawlId, crawlId));

  const frontier = new Set<string>();
  if (!visited.has(seedUrl)) frontier.add(seedUrl);
  for (const row of discoveredRows) {
    if (!visited.has(row.url)) frontier.add(row.url);
  }

  let enqueued = 0;
  for (const url of frontier) {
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
