// One-shot CLI: runs a full crawl to completion in-process (no separately
// running worker needed) and prints the resulting row counts.
//
//   tsx src/run-crawl.ts <seedUrl> [maxPages]

import { Worker } from 'bullmq';
import { count, eq } from 'drizzle-orm';
import {
  createDb,
  crawls,
  linkObservations,
  pageObservations,
  sites,
} from '@internal-link-auditor/db';
import { DEFAULT_CRAWL_CONFIG } from '@internal-link-auditor/core';
import { CRAWL_QUEUE_NAME, createCrawlQueue, createRedisConnection } from './queue.js';
import { startCrawl } from './crawlControl.js';
import { processCrawlJob } from './processor.js';
import { HostRateLimiter } from './http/rateLimiter.js';
import { RobotsCache } from './http/robots.js';

async function waitForDrain(
  queue: ReturnType<typeof createCrawlQueue>,
  pollMs = 500,
  stableChecksNeeded = 3
): Promise<void> {
  let stable = 0;
  while (stable < stableChecksNeeded) {
    const counts = await queue.getJobCounts('active', 'waiting', 'delayed');
    const pending = (counts.active ?? 0) + (counts.waiting ?? 0) + (counts.delayed ?? 0);
    stable = pending === 0 ? stable + 1 : 0;
    await new Promise((r) => setTimeout(r, pollMs));
  }
}

async function main() {
  const seedUrlArg = process.argv[2];
  if (!seedUrlArg) {
    console.error('Usage: tsx src/run-crawl.ts <seedUrl> [maxPages]');
    process.exitCode = 1;
    return;
  }
  const maxPagesArg = process.argv[3] ? Number.parseInt(process.argv[3], 10) : undefined;

  const seedUrl = new URL(seedUrlArg).href;
  const seedHost = new URL(seedUrl).host;

  const db = createDb();
  const connection = createRedisConnection();
  const queue = createCrawlQueue(connection);
  const rateLimiter = new HostRateLimiter();
  const robotsCache = new RobotsCache();

  const [site] = await db
    .insert(sites)
    .values({ domain: seedHost, name: seedHost })
    .onConflictDoUpdate({ target: sites.domain, set: { name: seedHost } })
    .returning();
  if (!site) throw new Error('Failed to create/find site.');

  const config = {
    ...DEFAULT_CRAWL_CONFIG,
    maxPages: maxPagesArg ?? DEFAULT_CRAWL_CONFIG.maxPages,
    seedHost,
  };

  const { crawlId } = await startCrawl(db, connection, queue, {
    siteId: site.id,
    seedUrl,
    config,
  });

  console.log(`Started crawl ${crawlId} for ${seedHost} (max ${config.maxPages} pages)...`);

  const worker = new Worker(
    CRAWL_QUEUE_NAME,
    (job) => processCrawlJob(job, { db, redis: connection, queue, rateLimiter, robotsCache }),
    { connection, concurrency: 10 }
  );
  worker.on('failed', (job, err) => {
    console.error(`  job ${job?.id} (${job?.data.url}) failed: ${err.message}`);
  });

  await waitForDrain(queue);
  await worker.close();

  await db
    .update(crawls)
    .set({ status: 'completed', finishedAt: new Date() })
    .where(eq(crawls.id, crawlId));

  const [pageCount] = await db
    .select({ n: count() })
    .from(pageObservations)
    .where(eq(pageObservations.crawlId, crawlId));
  const [linkCount] = await db
    .select({ n: count() })
    .from(linkObservations)
    .where(eq(linkObservations.crawlId, crawlId));

  console.log(`Crawl ${crawlId} complete.`);
  console.log(`  page_observations: ${pageCount?.n ?? 0}`);
  console.log(`  link_observations: ${linkCount?.n ?? 0}`);

  await queue.close();
  await connection.quit();
  await db.$client.end();
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
