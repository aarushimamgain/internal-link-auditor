import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { CRAWL_QUEUE_NAME, type CrawlJobData } from '@internal-link-auditor/core';

export { CRAWL_QUEUE_NAME };

export function createRedisConnection(): Redis {
  return new Redis(process.env.REDIS_URL ?? 'redis://localhost:6379', {
    maxRetriesPerRequest: null,
  });
}

export function createCrawlQueue(connection: Redis): Queue<CrawlJobData> {
  return new Queue<CrawlJobData>(CRAWL_QUEUE_NAME, { connection });
}

/** Atomically reserves one slot of the crawl's page budget. Returns false
 * once the cap is reached — the caller must not enqueue that job. */
export async function reserveBudget(
  redis: Redis,
  crawlId: number,
  maxPages: number
): Promise<boolean> {
  const count = await redis.incr(`crawl:${crawlId}:budget`);
  return count <= maxPages;
}
