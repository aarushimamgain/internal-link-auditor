import { Router } from 'express';
import { count, eq } from 'drizzle-orm';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import {
  createDb,
  crawls,
  linkObservations,
  pageObservations,
  sites,
} from '@internal-link-auditor/db';
import {
  CRAWL_QUEUE_NAME,
  DEFAULT_CRAWL_CONFIG,
  crawlJobId,
  type CrawlJobData,
} from '@internal-link-auditor/core';

interface CreateCrawlBody {
  seedUrl?: unknown;
  maxPages?: unknown;
  minDelayMs?: unknown;
  concurrencyPerHost?: unknown;
  userAgent?: unknown;
}

export function createCrawlsRouter(): Router {
  const db = createDb();
  const redis = new Redis(process.env.REDIS_URL ?? 'redis://localhost:6379', {
    maxRetriesPerRequest: null,
  });
  const queue = new Queue<CrawlJobData>(CRAWL_QUEUE_NAME, { connection: redis });

  const router = Router();

  router.post('/crawls', async (req, res) => {
    const body = (req.body ?? {}) as CreateCrawlBody;
    if (typeof body.seedUrl !== 'string') {
      res.status(400).json({ error: 'seedUrl is required' });
      return;
    }

    let seed: URL;
    try {
      seed = new URL(body.seedUrl);
    } catch {
      res.status(400).json({ error: 'seedUrl must be an absolute URL' });
      return;
    }
    if (seed.protocol !== 'http:' && seed.protocol !== 'https:') {
      res.status(400).json({ error: 'seedUrl must be http or https' });
      return;
    }

    const config = {
      userAgent:
        typeof body.userAgent === 'string' ? body.userAgent : DEFAULT_CRAWL_CONFIG.userAgent,
      minDelayMs:
        typeof body.minDelayMs === 'number' ? body.minDelayMs : DEFAULT_CRAWL_CONFIG.minDelayMs,
      maxPages: typeof body.maxPages === 'number' ? body.maxPages : DEFAULT_CRAWL_CONFIG.maxPages,
      concurrencyPerHost:
        typeof body.concurrencyPerHost === 'number'
          ? body.concurrencyPerHost
          : DEFAULT_CRAWL_CONFIG.concurrencyPerHost,
      requestTimeoutMs: DEFAULT_CRAWL_CONFIG.requestTimeoutMs,
      retryAttempts: DEFAULT_CRAWL_CONFIG.retryAttempts,
      seedHost: seed.host,
    };

    const [site] = await db
      .insert(sites)
      .values({ domain: seed.host, name: seed.host })
      .onConflictDoUpdate({ target: sites.domain, set: { name: seed.host } })
      .returning();
    if (!site) {
      res.status(500).json({ error: 'Failed to create site.' });
      return;
    }

    const [crawl] = await db
      .insert(crawls)
      .values({ siteId: site.id, status: 'running', config, startedAt: new Date() })
      .returning();
    if (!crawl) {
      res.status(500).json({ error: 'Failed to create crawl.' });
      return;
    }

    // Same queue name + job shape as apps/worker's processor
    // (@internal-link-auditor/core's crawl module is the single source of
    // truth for both sides of this contract).
    await queue.add(
      'fetch',
      { crawlId: crawl.id, siteId: site.id, url: seed.href, config },
      {
        jobId: crawlJobId(crawl.id, seed.href),
        attempts: config.retryAttempts,
        backoff: { type: 'exponential', delay: 2000 },
      }
    );

    res.status(202).json({ crawlId: crawl.id, siteId: site.id, status: crawl.status });
  });

  router.get('/crawls/:id', async (req, res) => {
    const crawlId = Number.parseInt(req.params.id, 10);
    if (Number.isNaN(crawlId)) {
      res.status(400).json({ error: 'invalid crawl id' });
      return;
    }

    const [crawl] = await db.select().from(crawls).where(eq(crawls.id, crawlId));
    if (!crawl) {
      res.status(404).json({ error: 'not found' });
      return;
    }

    const [pages] = await db
      .select({ n: count() })
      .from(pageObservations)
      .where(eq(pageObservations.crawlId, crawlId));
    const [links] = await db
      .select({ n: count() })
      .from(linkObservations)
      .where(eq(linkObservations.crawlId, crawlId));

    res.json({
      ...crawl,
      pageObservationCount: pages?.n ?? 0,
      linkObservationCount: links?.n ?? 0,
    });
  });

  return router;
}
