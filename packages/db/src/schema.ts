// Postgres schema (Drizzle ORM).
//
// Per CLAUDE.md's one architectural rule — store raw link OBSERVATIONS, derive
// graphs on demand — this schema splits cleanly into two halves:
//
//   RAW, append-only, never touched by canonicalisation:
//     sites, crawls, page_observations, link_observations, discovery_events
//
//   DERIVED, the output of a pure function run over the raw rows above,
//   safe to truncate and recompute at any time:
//     canonical_maps, analysis_runs, page_metrics, fix_recommendations
//
// A crawl is captured once. It can be re-analysed under all 6 canonicalisation
// policies (see CLAUDE.md) by inserting new canonical_maps + analysis_runs rows
// — never by re-crawling and never by mutating page_observations/link_observations.

import {
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  real,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

export const crawlStatusEnum = pgEnum('crawl_status', [
  'pending',
  'running',
  'completed',
  'failed',
]);

export const domContextEnum = pgEnum('dom_context', [
  'nav',
  'header',
  'footer',
  'main',
  'aside',
  'unknown',
]);

// The 6 discovery channels from CLAUDE.md's "Discovery channels" section.
export const discoveryChannelEnum = pgEnum('discovery_channel', [
  'link_graph',
  'xml_sitemap',
  'robots_sitemap',
  'html_sitemap',
  'rss_atom',
  'llms_txt',
]);

// The 6 ordered, cumulative canonicalisation policies from CLAUDE.md. The
// policy functions themselves live in packages/core — this enum is just a
// label for which one produced a given canonical_maps / analysis_runs row.
export const canonicalisationPolicyEnum = pgEnum('canonicalisation_policy', [
  'P0',
  'P1',
  'P2',
  'P3',
  'P4',
  'P5',
]);

// ---------------------------------------------------------------------------
// Raw tables
// ---------------------------------------------------------------------------

export const sites = pgTable('sites', {
  id: serial('id').primaryKey(),
  domain: text('domain').notNull().unique(),
  name: text('name'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const crawls = pgTable('crawls', {
  id: serial('id').primaryKey(),
  siteId: integer('site_id')
    .notNull()
    .references(() => sites.id, { onDelete: 'cascade' }),
  status: crawlStatusEnum('status').notNull().default('pending'),
  // Full crawl config snapshot (seed URL, user agent, min delay, max pages,
  // obey-robots flag, ...) so every crawl is independently reproducible —
  // see CLAUDE.md "Crawl ethics".
  config: jsonb('config').notNull(),
  startedAt: timestamp('started_at', { withTimezone: true }),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const pageObservations = pgTable(
  'page_observations',
  {
    id: serial('id').primaryKey(),
    crawlId: integer('crawl_id')
      .notNull()
      .references(() => crawls.id, { onDelete: 'cascade' }),
    urlRaw: text('url_raw').notNull(),
    finalUrl: text('final_url'),
    status: integer('status'),
    // Ordered array of redirect hops, e.g. [{ status, url }, ...].
    redirectChain: jsonb('redirect_chain'),
    contentHash: text('content_hash'),
    // Raw, unresolved rel=canonical href as declared on the page — never
    // resolved or normalised at write time.
    relCanonical: text('rel_canonical'),
    title: text('title'),
    // Boilerplate-stripped visible body text. This is a raw page observation
    // used by the TF-IDF donor matcher; it is never canonicalised in place.
    bodyText: text('body_text'),
    wordCount: integer('word_count'),
    templateSignature: text('template_signature'),
    fetchedAt: timestamp('fetched_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    crawlIdx: index('page_observations_crawl_id_idx').on(table.crawlId),
  })
);

export const linkObservations = pgTable(
  'link_observations',
  {
    id: serial('id').primaryKey(),
    crawlId: integer('crawl_id')
      .notNull()
      .references(() => crawls.id, { onDelete: 'cascade' }),
    sourcePageId: integer('source_page_id')
      .notNull()
      .references(() => pageObservations.id, { onDelete: 'cascade' }),
    hrefRaw: text('href_raw').notNull(),
    resolvedUrl: text('resolved_url').notNull(),
    anchorText: text('anchor_text'),
    relAttrs: text('rel_attrs').array(),
    domContext: domContextEnum('dom_context').notNull().default('unknown'),
    positionIndex: integer('position_index').notNull(),
  },
  (table) => ({
    crawlIdx: index('link_observations_crawl_id_idx').on(table.crawlId),
  })
);

export const discoveryEvents = pgTable(
  'discovery_events',
  {
    id: serial('id').primaryKey(),
    crawlId: integer('crawl_id')
      .notNull()
      .references(() => crawls.id, { onDelete: 'cascade' }),
    urlRaw: text('url_raw').notNull(),
    channel: discoveryChannelEnum('channel').notNull(),
    discoveredAt: timestamp('discovered_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    crawlIdx: index('discovery_events_crawl_id_idx').on(table.crawlId),
  })
);

// ---------------------------------------------------------------------------
// Derived tables — outputs of pure functions over the raw tables above.
// Safe to delete and recompute; never written to by the crawler.
// ---------------------------------------------------------------------------

export const canonicalMaps = pgTable(
  'canonical_maps',
  {
    id: serial('id').primaryKey(),
    crawlId: integer('crawl_id')
      .notNull()
      .references(() => crawls.id, { onDelete: 'cascade' }),
    policyId: canonicalisationPolicyEnum('policy_id').notNull(),
    urlRaw: text('url_raw').notNull(),
    urlCanonical: text('url_canonical').notNull(),
  },
  (table) => ({
    // One raw URL maps to exactly one canonical URL under a given policy —
    // this is the memoised output of a pure function, so it must be unique.
    // Also serves lookups by (crawl_id) and (crawl_id, policy_id) via prefix.
    uniqueMapping: uniqueIndex('canonical_maps_crawl_policy_url_raw_key').on(
      table.crawlId,
      table.policyId,
      table.urlRaw
    ),
  })
);

export const analysisRuns = pgTable(
  'analysis_runs',
  {
    id: serial('id').primaryKey(),
    crawlId: integer('crawl_id')
      .notNull()
      .references(() => crawls.id, { onDelete: 'cascade' }),
    policyId: canonicalisationPolicyEnum('policy_id').notNull(),
    boilerplateStripped: boolean('boilerplate_stripped').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    crawlIdx: index('analysis_runs_crawl_id_idx').on(table.crawlId),
  })
);

export const pageMetrics = pgTable(
  'page_metrics',
  {
    id: serial('id').primaryKey(),
    analysisRunId: integer('analysis_run_id')
      .notNull()
      .references(() => analysisRuns.id, { onDelete: 'cascade' }),
    urlCanonical: text('url_canonical').notNull(),
    pagerank: real('pagerank').notNull(),
    harmonic: real('harmonic').notNull(),
    // Null when the page has no path from the seed in the link graph
    // (e.g. an orphan discovered only via a non-link channel).
    depth: integer('depth'),
    inDegree: integer('in_degree').notNull().default(0),
    uniqueInDegree: integer('unique_in_degree').notNull().default(0),
  },
  (table) => ({
    // Leading column (analysis_run_id) serves "metrics for this run" lookups;
    // uniqueness enforces one metrics row per canonical URL per run.
    runUrlKey: uniqueIndex('page_metrics_run_url_key').on(table.analysisRunId, table.urlCanonical),
  })
);

export const fixRecommendations = pgTable(
  'fix_recommendations',
  {
    id: serial('id').primaryKey(),
    analysisRunId: integer('analysis_run_id')
      .notNull()
      .references(() => analysisRuns.id, { onDelete: 'cascade' }),
    target: text('target').notNull(),
    donor: text('donor').notNull(),
    deltaPr: real('delta_pr').notNull(),
    importance: real('importance').notNull(),
    confidence: real('confidence').notNull(),
    effort: real('effort').notNull(),
    priority: real('priority').notNull(),
    rank: integer('rank').notNull(),
  },
  (table) => ({
    // Serves the core "prioritised fix list for this run" query directly.
    runPriorityIdx: index('fix_recommendations_run_id_priority_idx').on(
      table.analysisRunId,
      table.priority.desc()
    ),
  })
);
