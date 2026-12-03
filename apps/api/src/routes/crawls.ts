import { Router, type RequestHandler } from 'express';
import { and, count, desc, eq, inArray, max, sql } from 'drizzle-orm';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import {
  analysisRuns,
  canonicalMaps,
  createDb,
  crawls,
  fixRecommendations,
  linkObservations,
  pageMetrics,
  pageObservations,
  sites,
} from '@internal-link-auditor/db';
import {
  ANALYSIS_QUEUE_NAME,
  CRAWL_QUEUE_NAME,
  flagTargets,
  mergeRecommendations,
  unifierFromCanonicalMaps,
  type AnalysisJobData,
  type PageMetric,
  type PolicyId,
  type Recommendation,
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

// Express 4 does not forward rejected promises to the error middleware: an
// uncaught DB/Redis error would crash the whole process. Route it to next().
const asyncHandler =
  (fn: RequestHandler): RequestHandler =>
  (req, res, next) =>
    Promise.resolve(fn(req, res, next)).catch(next);

export function createCrawlsRouter(): Router {
  const db = createDb();
  const redis = new Redis(process.env.REDIS_URL ?? 'redis://localhost:6379', {
    maxRetriesPerRequest: null,
  });
  const queue = new Queue<CrawlJobData>(CRAWL_QUEUE_NAME, { connection: redis });
  const analysisQueue = new Queue<AnalysisJobData>(ANALYSIS_QUEUE_NAME, { connection: redis });

  const router = Router();

  router.post(
    '/crawls',
    asyncHandler(async (req, res) => {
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
        seedUrl: seed.href,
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
    })
  );

  /** Jobs of one crawl still in the queue, by state. Small crawls (<= a few
   * hundred jobs) make a full scan cheap enough for a polling UI. */
  async function queueState(crawlId: number) {
    const pendingJobs = await queue.getJobs(['waiting', 'prioritized', 'delayed', 'paused'], 0, -1);
    const activeJobs = await queue.getJobs(['active'], 0, -1);
    const failedJobs = await queue.getJobs(['failed'], 0, -1);
    const mine = (jobs: typeof pendingJobs) =>
      jobs.filter((j) => j && j.data && j.data.crawlId === crawlId);
    const failed = mine(failedJobs);
    return {
      waiting: mine(pendingJobs).length,
      active: mine(activeJobs).length,
      failed: failed.length,
      failures: failed.slice(0, 10).map((j) => ({ url: j.data.url, reason: j.failedReason })),
    };
  }

  /**
   * The queue worker has no notion of "crawl finished": a crawl is done once
   * none of its jobs are waiting or running. Finalise it so the stored status
   * stops saying "running" forever. The grace period covers the gap between
   * inserting the crawl row and enqueueing its seed job.
   */
  async function finaliseIfDone(crawlId: number, q?: Awaited<ReturnType<typeof queueState>>) {
    const [crawl] = await db.select().from(crawls).where(eq(crawls.id, crawlId));
    if (!crawl || crawl.status !== 'running') return crawl;
    if (crawl.startedAt === null || Date.now() - crawl.startedAt.getTime() < 10_000) return crawl;
    const state = q ?? (await queueState(crawlId));
    if (state.waiting + state.active > 0) return crawl;
    const [pages] = await db
      .select({ n: count(), lastFetchedAt: max(pageObservations.fetchedAt) })
      .from(pageObservations)
      .where(eq(pageObservations.crawlId, crawlId));
    const [updated] = await db
      .update(crawls)
      .set({
        status: (pages?.n ?? 0) > 0 ? 'completed' : 'failed',
        finishedAt: pages?.lastFetchedAt ?? new Date(),
      })
      .where(and(eq(crawls.id, crawlId), eq(crawls.status, 'running')))
      .returning();
    return updated ?? crawl;
  }

  router.get(
    '/crawls',
    asyncHandler(async (_req, res) => {
      const rows = await db
        .select({
          id: crawls.id,
          status: crawls.status,
          host: sites.domain,
          startedAt: crawls.startedAt,
          finishedAt: crawls.finishedAt,
          pageObservationCount: sql<number>`(select count(*)::int from ${pageObservations} where ${pageObservations.crawlId} = ${crawls.id})`,
        })
        .from(crawls)
        .innerJoin(sites, eq(sites.id, crawls.siteId))
        .orderBy(desc(crawls.id))
        .limit(25);
      for (const row of rows) {
        if (row.status !== 'running') continue;
        const updated = await finaliseIfDone(row.id);
        if (updated) {
          row.status = updated.status;
          row.finishedAt = updated.finishedAt;
        }
      }
      res.json(rows);
    })
  );

  router.get(
    '/crawls/:id',
    asyncHandler(async (req, res) => {
      const crawlId = Number.parseInt(String(req.params.id), 10);
      if (Number.isNaN(crawlId)) {
        res.status(400).json({ error: 'invalid crawl id' });
        return;
      }

      let [crawl] = await db.select().from(crawls).where(eq(crawls.id, crawlId));
      if (!crawl) {
        res.status(404).json({ error: 'not found' });
        return;
      }
      const [site] = await db.select().from(sites).where(eq(sites.id, crawl.siteId));

      const [pages] = await db
        .select({ n: count(), lastFetchedAt: max(pageObservations.fetchedAt) })
        .from(pageObservations)
        .where(eq(pageObservations.crawlId, crawlId));
      const [links] = await db
        .select({ n: count() })
        .from(linkObservations)
        .where(eq(linkObservations.crawlId, crawlId));
      const statusCodes = await db
        .select({ status: pageObservations.status, n: count() })
        .from(pageObservations)
        .where(eq(pageObservations.crawlId, crawlId))
        .groupBy(pageObservations.status)
        .orderBy(pageObservations.status);
      const recentPages = await db
        .select({
          id: pageObservations.id,
          url: pageObservations.urlRaw,
          status: pageObservations.status,
          title: pageObservations.title,
          wordCount: pageObservations.wordCount,
          fetchedAt: pageObservations.fetchedAt,
        })
        .from(pageObservations)
        .where(eq(pageObservations.crawlId, crawlId))
        .orderBy(desc(pageObservations.id))
        .limit(15);

      const q = await queueState(crawlId);
      const pageCount = pages?.n ?? 0;

      if (crawl.status === 'running') crawl = (await finaliseIfDone(crawl.id, q)) ?? crawl;

      res.json({
        ...crawl,
        crawlId: crawl.id,
        host: site?.domain ?? null,
        pageObservationCount: pageCount,
        linkObservationCount: links?.n ?? 0,
        lastFetchedAt: pages?.lastFetchedAt ?? null,
        queue: q,
        statusCodes,
        recentPages,
      });
    })
  );

  /** The most recent analysis job for a crawl, in any state. */
  async function latestAnalysisJob(crawlId: number) {
    const jobs = await analysisQueue.getJobs(
      ['active', 'waiting', 'delayed', 'prioritized', 'failed', 'completed'],
      0,
      500
    );
    return jobs
      .filter((j) => j && j.data && j.data.crawlId === crawlId)
      .sort((a, b) => b.timestamp - a.timestamp)[0];
  }

  router.post(
    '/crawls/:id/analyse',
    asyncHandler(async (req, res) => {
      const crawlId = Number.parseInt(String(req.params.id), 10);
      const [crawl] = await db.select().from(crawls).where(eq(crawls.id, crawlId));
      if (!crawl) {
        res.status(404).json({ error: 'not found' });
        return;
      }
      if (crawl.status === 'running' || crawl.status === 'pending') {
        res.status(409).json({ error: 'Wait for the crawl to finish before analysing it.' });
        return;
      }
      const [pages] = await db
        .select({ n: count() })
        .from(pageObservations)
        .where(eq(pageObservations.crawlId, crawlId));
      if (!pages?.n) {
        res
          .status(409)
          .json({ error: 'This crawl fetched no pages, so there is nothing to analyse.' });
        return;
      }
      const existing = await latestAnalysisJob(crawlId);
      if (existing && ['active', 'waiting'].includes(await existing.getState())) {
        res.status(202).json({ state: 'running' });
        return;
      }
      await analysisQueue.add(
        'analyse',
        { crawlId },
        { jobId: `analyse-${crawlId}-${Date.now()}`, attempts: 1 }
      );
      res.status(202).json({ state: 'queued' });
    })
  );

  router.get(
    '/crawls/:id/fixes',
    asyncHandler(async (req, res) => {
      const crawlId = Number.parseInt(String(req.params.id), 10);
      if (Number.isNaN(crawlId)) {
        res.status(400).json({ error: 'invalid crawl id' });
        return;
      }

      const [text] = await db
        .select({ total: count(), withText: count(pageObservations.bodyText) })
        .from(pageObservations)
        .where(eq(pageObservations.crawlId, crawlId));
      const textCoverage = text?.total ? text.withText / text.total : 0;

      // Latest run per policy = the most recent analysis.
      const runs = await db
        .select()
        .from(analysisRuns)
        .where(eq(analysisRuns.crawlId, crawlId))
        .orderBy(desc(analysisRuns.id));
      const latest = new Map<PolicyId, (typeof runs)[number]>();
      for (const r of runs) if (!latest.has(r.policyId)) latest.set(r.policyId, r);
      const latestRuns = [...latest.values()].sort((a, b) => a.policyId.localeCompare(b.policyId));
      const ranAt = latestRuns.reduce<Date | null>(
        (m, r) => (m === null || r.createdAt > m ? r.createdAt : m),
        null
      );

      const job = await latestAnalysisJob(crawlId);
      const jobState = job ? await job.getState() : undefined;
      let state: 'none' | 'running' | 'failed' | 'done' = latestRuns.length ? 'done' : 'none';
      let error: string | undefined;
      if (jobState === 'active' || jobState === 'waiting' || jobState === 'prioritized')
        state = 'running';
      else if (jobState === 'failed' && (!ranAt || job!.timestamp > ranAt.getTime())) {
        state = 'failed';
        error = job!.failedReason;
      }

      const runIds = latestRuns.map((r) => r.id);
      const metricRows = runIds.length
        ? await db.select().from(pageMetrics).where(inArray(pageMetrics.analysisRunId, runIds))
        : [];
      const recRows = runIds.length
        ? await db
            .select()
            .from(fixRecommendations)
            .where(inArray(fixRecommendations.analysisRunId, runIds))
        : [];

      const perPolicy = latestRuns.map((run) => {
        const metrics: PageMetric[] = metricRows
          .filter((m) => m.analysisRunId === run.id)
          .map(({ id: _id, analysisRunId: _r, ...m }) => m);
        const homepage = metrics.find((m) => m.depth === 0)?.urlCanonical;
        const flags = flagTargets(metrics, homepage);
        const recommendations: Recommendation[] = recRows
          .filter((r) => r.analysisRunId === run.id)
          .map((r) => ({
            donor: r.donor,
            target: r.target,
            similarity: 0,
            deltaPr: r.deltaPr,
            importance: r.importance,
            confidence: r.confidence,
            effort: r.effort <= 1 ? 'low' : r.effort <= 2 ? 'medium' : 'high',
            priority: r.priority,
          }));
        const reasons = [...flags.values()].flat();
        return {
          summary: {
            policyId: run.policyId,
            pages: metrics.length,
            maxDepth: metrics.reduce((m, x) => Math.max(m, x.depth ?? 0), 0),
            flagged: flags.size,
            unreachable: reasons.filter((r) => r === 'unreachable').length,
            overDeep: reasons.filter((r) => r === 'over-deep').length,
            starved: reasons.filter((r) => r === 'authority-starved').length,
            fixes: recommendations.length,
          },
          result: { policyId: run.policyId, metrics, flags, recommendations },
        };
      });

      const mapRows = runIds.length
        ? await db
            .select({
              policyId: canonicalMaps.policyId,
              urlRaw: canonicalMaps.urlRaw,
              urlCanonical: canonicalMaps.urlCanonical,
            })
            .from(canonicalMaps)
            .where(eq(canonicalMaps.crawlId, crawlId))
        : [];
      const maps = new Map<PolicyId, Map<string, string>>();
      for (const row of mapRows) {
        const m = maps.get(row.policyId) ?? new Map<string, string>();
        m.set(row.urlRaw, row.urlCanonical);
        maps.set(row.policyId, m);
      }

      const fixes = mergeRecommendations(
        perPolicy.map((p) => p.result),
        unifierFromCanonicalMaps(maps)
      )
        .slice(0, 25)
        .map(({ similarity: _s, ...f }) => f);

      res.json({
        state,
        error,
        progress: state === 'running' ? (job?.progress ?? 0) : undefined,
        ranAt,
        textCoverage,
        policies: perPolicy.map((p) => p.summary),
        fixes,
      });
    })
  );

  return router;
}
