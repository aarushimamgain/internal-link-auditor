import { Worker } from 'bullmq';
import { createDb } from '@internal-link-auditor/db';
import { ANALYSIS_QUEUE_NAME, type AnalysisJobData } from '@internal-link-auditor/core';
import { CRAWL_QUEUE_NAME, createCrawlQueue, createRedisConnection } from './queue.js';
import { processAnalysisJob } from './analysis.js';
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

// One analysis at a time: it is CPU-bound and would otherwise starve crawls.
const analysisWorker = new Worker<AnalysisJobData>(
  ANALYSIS_QUEUE_NAME,
  (job) => processAnalysisJob(job, db),
  { connection, concurrency: 1, lockDuration: 10 * 60_000 }
);
analysisWorker.on('failed', (job, err) => {
  console.error(`analysis of crawl ${job?.data.crawlId} failed:`, err.message);
});

console.log(
  `worker started, listening on queues "${CRAWL_QUEUE_NAME}" and "${ANALYSIS_QUEUE_NAME}"`
);
