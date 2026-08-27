// Seeds one small fixture site: a home page and an about page that link to
// each other, plus a third page that the sitemap channel discovers but that
// nothing in the link graph points to. It exists to make the orphan-detection
// query (see CLAUDE.md "Discovery channels") demonstrable against real rows
// without needing a live crawl.
//
// The canonical_maps / analysis_runs / page_metrics / fix_recommendations
// rows below are hand-computed for this fixture, not produced by the P0
// policy function or the scoring function — those still live as TODOs in
// packages/core. Re-run: this script deletes the fixture site (which cascades
// to everything under it) before re-inserting, so it's safe to run repeatedly.

import { eq } from 'drizzle-orm';
import { createDb } from './index.js';
import {
  analysisRuns,
  canonicalMaps,
  crawls,
  discoveryEvents,
  fixRecommendations,
  linkObservations,
  pageMetrics,
  pageObservations,
  sites,
} from './schema.js';

const FIXTURE_DOMAIN = 'example-fixture.test';

async function seed() {
  const db = createDb();

  await db.delete(sites).where(eq(sites.domain, FIXTURE_DOMAIN));

  const [site] = await db
    .insert(sites)
    .values({ domain: FIXTURE_DOMAIN, name: 'Fixture Site' })
    .returning();
  if (!site) throw new Error('Insert into sites returned no row.');

  const [crawl] = await db
    .insert(crawls)
    .values({
      siteId: site.id,
      status: 'completed',
      config: {
        seedUrl: `https://${FIXTURE_DOMAIN}/`,
        userAgent:
          'InternalLinkAuditor/0.1 (+https://github.com/aarushimamgain/internal-link-auditor)',
        minDelayMs: 500,
        maxPages: 500,
        obeyRobots: true,
      },
      startedAt: new Date(),
      finishedAt: new Date(),
    })
    .returning();
  if (!crawl) throw new Error('Insert into crawls returned no row.');

  const [home, about, orphan] = await db
    .insert(pageObservations)
    .values([
      {
        crawlId: crawl.id,
        urlRaw: `https://${FIXTURE_DOMAIN}/`,
        finalUrl: `https://${FIXTURE_DOMAIN}/`,
        status: 200,
        redirectChain: [],
        contentHash: 'hash-home',
        title: 'Fixture Home',
        wordCount: 120,
        templateSignature: 'sig-a',
      },
      {
        crawlId: crawl.id,
        urlRaw: `https://${FIXTURE_DOMAIN}/about`,
        finalUrl: `https://${FIXTURE_DOMAIN}/about`,
        status: 200,
        redirectChain: [],
        contentHash: 'hash-about',
        title: 'About',
        wordCount: 80,
        templateSignature: 'sig-a',
      },
      {
        // Fetched (e.g. via sitemap seeding) but never linked to from any
        // other page — the orphan-report page.
        crawlId: crawl.id,
        urlRaw: `https://${FIXTURE_DOMAIN}/orphan-report`,
        finalUrl: `https://${FIXTURE_DOMAIN}/orphan-report`,
        status: 200,
        redirectChain: [],
        contentHash: 'hash-orphan',
        title: 'Orphan Report',
        wordCount: 200,
        templateSignature: 'sig-b',
      },
    ])
    .returning();
  if (!home || !about || !orphan)
    throw new Error('Insert into page_observations returned fewer than 3 rows.');

  await db.insert(linkObservations).values([
    {
      crawlId: crawl.id,
      sourcePageId: home.id,
      hrefRaw: '/about',
      resolvedUrl: `https://${FIXTURE_DOMAIN}/about`,
      anchorText: 'About us',
      domContext: 'nav',
      positionIndex: 0,
    },
    {
      crawlId: crawl.id,
      sourcePageId: about.id,
      hrefRaw: '/',
      resolvedUrl: `https://${FIXTURE_DOMAIN}/`,
      anchorText: 'Home',
      domContext: 'footer',
      positionIndex: 0,
    },
  ]);

  await db.insert(discoveryEvents).values([
    { crawlId: crawl.id, urlRaw: `https://${FIXTURE_DOMAIN}/about`, channel: 'link_graph' },
    {
      crawlId: crawl.id,
      urlRaw: `https://${FIXTURE_DOMAIN}/orphan-report`,
      channel: 'xml_sitemap',
    },
  ]);

  // P0 is identity on this already-clean fixture data; a real crawl would
  // run these through the P0 policy function in packages/core instead.
  await db.insert(canonicalMaps).values([
    { crawlId: crawl.id, policyId: 'P0', urlRaw: home.urlRaw, urlCanonical: home.urlRaw },
    { crawlId: crawl.id, policyId: 'P0', urlRaw: about.urlRaw, urlCanonical: about.urlRaw },
    { crawlId: crawl.id, policyId: 'P0', urlRaw: orphan.urlRaw, urlCanonical: orphan.urlRaw },
  ]);

  const [analysisRun] = await db
    .insert(analysisRuns)
    .values({ crawlId: crawl.id, policyId: 'P0', boilerplateStripped: false })
    .returning();
  if (!analysisRun) throw new Error('Insert into analysis_runs returned no row.');

  await db.insert(pageMetrics).values([
    {
      analysisRunId: analysisRun.id,
      urlCanonical: home.urlRaw,
      pagerank: 0.42,
      harmonic: 0.65,
      depth: 0,
      inDegree: 1,
      uniqueInDegree: 1,
    },
    {
      analysisRunId: analysisRun.id,
      urlCanonical: about.urlRaw,
      pagerank: 0.35,
      harmonic: 0.5,
      depth: 1,
      inDegree: 1,
      uniqueInDegree: 1,
    },
    {
      analysisRunId: analysisRun.id,
      urlCanonical: orphan.urlRaw,
      pagerank: 0.05,
      harmonic: 0,
      depth: null, // unreachable via the link graph
      inDegree: 0,
      uniqueInDegree: 0,
    },
  ]);

  // Priority(t) = (dPR(t) / PR_mean) * Importance(t) * Confidence(t) / Effort(t)
  // PR_mean = (0.42 + 0.35 + 0.05) / 3 ≈ 0.2733
  await db.insert(fixRecommendations).values({
    analysisRunId: analysisRun.id,
    target: orphan.urlRaw,
    donor: home.urlRaw,
    deltaPr: 0.08,
    importance: 0.6,
    confidence: 1, // flagged under this run's single policy; a real run spans all 6
    effort: 0.2,
    priority: ((0.08 / 0.2733) * 0.6 * 1) / 0.2,
    rank: 1,
  });

  console.log(
    `Seeded fixture site "${FIXTURE_DOMAIN}" (site ${site.id}, crawl ${crawl.id}, analysis run ${analysisRun.id}).`
  );

  await db.$client.end();
}

seed().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
