import type { Job } from 'bullmq';
import { asc, eq } from 'drizzle-orm';
import {
  analysisRuns,
  canonicalMaps,
  crawls,
  fixRecommendations,
  linkObservations,
  pageMetrics,
  pageObservations,
  type Database,
} from '@internal-link-auditor/db';
import {
  analyseCrawl,
  type AnalysisJobData,
  type AnalysisPage,
  type RedirectHop,
} from '@internal-link-auditor/core';

const EFFORT_WEIGHT = { low: 1, medium: 2, high: 3 } as const;
const CHUNK = 1000;

async function insertChunked<T>(rows: T[], insert: (chunk: T[]) => Promise<unknown>) {
  for (let i = 0; i < rows.length; i += CHUNK) await insert(rows.slice(i, i + CHUNK));
}

/**
 * Analyses one crawl under all six policies and persists every derived
 * artefact: canonical maps, one analysis_run per policy, its page metrics
 * and its ranked fix recommendations. Raw observations are only read.
 */
export async function processAnalysisJob(job: Job<AnalysisJobData>, db: Database) {
  const { crawlId } = job.data;
  const [crawl] = await db.select().from(crawls).where(eq(crawls.id, crawlId));
  if (!crawl) throw new Error(`Crawl ${crawlId} does not exist.`);

  const pageRows = await db
    .select({
      id: pageObservations.id,
      urlRaw: pageObservations.urlRaw,
      relCanonical: pageObservations.relCanonical,
      redirectChain: pageObservations.redirectChain,
      bodyText: pageObservations.bodyText,
    })
    .from(pageObservations)
    .where(eq(pageObservations.crawlId, crawlId))
    .orderBy(asc(pageObservations.id));
  if (pageRows.length === 0) throw new Error(`Crawl ${crawlId} has no fetched pages.`);
  const pages: AnalysisPage[] = pageRows.map((p) => ({
    ...p,
    redirectChain: (p.redirectChain as RedirectHop[] | null) ?? null,
  }));
  const links = await db
    .select({
      sourcePageId: linkObservations.sourcePageId,
      resolvedUrl: linkObservations.resolvedUrl,
      domContext: linkObservations.domContext,
    })
    .from(linkObservations)
    .where(eq(linkObservations.crawlId, crawlId));

  // Older crawls did not store seedUrl; their first fetched page is the seed.
  const config = crawl.config as { seedUrl?: string } | null;
  const homepageRaw = config?.seedUrl ?? pages[0]!.urlRaw;

  await job.updateProgress(10);
  const started = Date.now();
  const results = analyseCrawl({ homepageRaw, pages, links });
  console.log(
    `analysis of crawl ${crawlId}: ${pages.length} pages, ${links.length} links, ${((Date.now() - started) / 1000).toFixed(1)}s`
  );
  await job.updateProgress(80);

  await db.transaction(async (tx) => {
    // Canonical maps are a memo of pure functions: replace, never merge.
    await tx.delete(canonicalMaps).where(eq(canonicalMaps.crawlId, crawlId));
    for (const r of results) {
      await insertChunked(
        [...r.canonicalMap].map(([urlRaw, urlCanonical]) => ({
          crawlId,
          policyId: r.policyId,
          urlRaw,
          urlCanonical,
        })),
        (chunk) => tx.insert(canonicalMaps).values(chunk)
      );
      const [run] = await tx
        .insert(analysisRuns)
        .values({ crawlId, policyId: r.policyId, boilerplateStripped: false })
        .returning();
      if (!run) throw new Error('Insert into analysis_runs returned no row.');
      await insertChunked(
        r.metrics.map((m) => ({ ...m, analysisRunId: run.id })),
        (chunk) => tx.insert(pageMetrics).values(chunk)
      );
      await insertChunked(
        r.recommendations.map((rec, i) => ({
          analysisRunId: run.id,
          target: rec.target,
          donor: rec.donor,
          deltaPr: rec.deltaPr,
          importance: rec.importance,
          confidence: rec.confidence,
          effort: EFFORT_WEIGHT[rec.effort],
          priority: rec.priority,
          rank: i + 1,
        })),
        (chunk) => tx.insert(fixRecommendations).values(chunk)
      );
    }
  });
  await job.updateProgress(100);
  return {
    policies: results.length,
    recommendations: results.map((r) => r.recommendations.length),
  };
}
