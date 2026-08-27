import { Worker } from 'bullmq';
import { createDb } from '@internal-link-auditor/db';
import { CRAWL_QUEUE_NAME, createCrawlQueue, createRedisConnection } from './queue.js';
import { processCrawlJob } from './processor.js';
import { HostRateLimiter } from './http/rateLimiter.js';
import { RobotsCache } from './http/robots.js';

const connection = createRedisConnection();
const db = createDb();
const queue = createCrawlQueue(connection);
const rateLimiter = new HostRateLimiter();
const robotsCache = new RobotsCache();

const worker = new Worker(
  CRAWL_QUEUE_NAME,
  (job) => processCrawlJob(job, { db, redis: connection, queue, rateLimiter, robotsCache }),
  { connection, concurrency: 10 }
);

worker.on('failed', (job, err) => {
  console.error(`crawl job ${job?.id} (${job?.data.url}) failed:`, err.message);
});

console.log(`worker started, listening on queue "${CRAWL_QUEUE_NAME}"`);
