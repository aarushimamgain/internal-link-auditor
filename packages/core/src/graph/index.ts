import graphology, { type DirectedGraph } from 'graphology';
import { pagerank } from 'graphology-metrics/centrality/index.js';

// graphology 0.25 ships no "exports" map, so Node's ESM loader gets the CJS
// build, which only offers a default export: named imports fail at runtime.
const { DirectedGraph: DirectedGraphCtor } = graphology;
import { and, eq } from 'drizzle-orm';
import {
  analysisRuns,
  canonicalMaps,
  crawls,
  discoveryEvents,
  linkObservations,
  pageMetrics,
  pageObservations,
  type Database,
} from '@internal-link-auditor/db';

export type PolicyId = 'P0' | 'P1' | 'P2' | 'P3' | 'P4' | 'P5';
export type DiscoveryChannel =
  'link_graph' | 'xml_sitemap' | 'robots_sitemap' | 'html_sitemap' | 'rss_atom' | 'llms_txt';

export interface StoredPageObservation {
  id: number;
  urlRaw: string;
}

export interface StoredLinkObservation {
  sourcePageId: number;
  resolvedUrl: string;
  domContext: string;
}

export interface StoredDiscoveryEvent {
  urlRaw: string;
  channel: DiscoveryChannel;
}

export interface GraphInput {
  homepageRaw: string;
  pages: StoredPageObservation[];
  links: StoredLinkObservation[];
  /** The persisted canonical_map rows for exactly one crawl/policy. */
  canonicalMap: Map<string, string>;
  discoveryEvents?: StoredDiscoveryEvent[];
}

export interface GraphOptions {
  stripBoilerplate?: boolean;
  /** A pair is boilerplate when it appears on strictly more than this share of crawled pages. */
  boilerplateThreshold?: number;
  logger?: (message: string) => void;
}

export interface StrippedTemplateEdge {
  target: string;
  domContext: string;
  sourcePageCount: number;
  pageShare: number;
}

export interface GraphBuildResult {
  graph: DirectedGraph;
  homepage: string | undefined;
  strippedTemplateEdges: StrippedTemplateEdge[];
}

export interface PageMetric {
  urlCanonical: string;
  pagerank: number;
  harmonic: number;
  depth: number | null;
  inDegree: number;
  uniqueInDegree: number;
}

export interface OrphanReconciliation {
  reachable: Set<string>;
  nonLinkDiscovered: Set<string>;
  orphans: Set<string>;
  /** Number newly contributed when channels are considered in this stable order. */
  marginalYield: Record<Exclude<DiscoveryChannel, 'link_graph'>, number>;
  /** The same marginal calculation restricted to pages unreachable from the homepage. */
  marginalOrphanYield: Record<Exclude<DiscoveryChannel, 'link_graph'>, number>;
}

const NON_LINK_CHANNELS: Exclude<DiscoveryChannel, 'link_graph'>[] = [
  'xml_sitemap',
  'robots_sitemap',
  'html_sitemap',
  'rss_atom',
  'llms_txt',
];

/**
 * Pure graph construction from stored raw observations and their already-persisted
 * canonical map. No canonicalisation policy is applied here.
 */
export function buildGraphFromStoredObservations(
  input: GraphInput,
  options: GraphOptions = {}
): GraphBuildResult {
  const threshold = options.boilerplateThreshold ?? 0.7;
  if (!(threshold >= 0 && threshold <= 1)) {
    throw new RangeError('boilerplateThreshold must be between 0 and 1.');
  }

  const graph = new DirectedGraphCtor();
  const pageUrlById = new Map(input.pages.map((page) => [page.id, page.urlRaw]));
  const pageNodes = new Set<string>();
  for (const page of input.pages) {
    const canonical = input.canonicalMap.get(page.urlRaw);
    if (canonical) pageNodes.add(canonical);
  }
  for (const node of pageNodes) graph.addNode(node);

  type ResolvedLink = { source: string; target: string; domContext: string };
  const resolvedLinks: ResolvedLink[] = [];
  for (const link of input.links) {
    const sourceRaw = pageUrlById.get(link.sourcePageId);
    const source = sourceRaw ? input.canonicalMap.get(sourceRaw) : undefined;
    const target = input.canonicalMap.get(link.resolvedUrl);
    if (source && target && pageNodes.has(source) && pageNodes.has(target)) {
      resolvedLinks.push({ source, target, domContext: link.domContext });
    }
  }

  // Count each pair once per source page: duplicated markup within one page must
  // not make a template look site-wide.
  const sourcesByTemplatePair = new Map<string, Set<string>>();
  for (const link of resolvedLinks) {
    const key = JSON.stringify([link.target, link.domContext]);
    const sources = sourcesByTemplatePair.get(key) ?? new Set<string>();
    sources.add(link.source);
    sourcesByTemplatePair.set(key, sources);
  }
  const stripped = [...sourcesByTemplatePair.entries()]
    .map(([key, sources]) => {
      const [target, domContext] = JSON.parse(key) as [string, string];
      return {
        target,
        domContext,
        sourcePageCount: sources.size,
        pageShare: input.pages.length === 0 ? 0 : sources.size / input.pages.length,
      };
    })
    .filter((edge) => edge.pageShare > threshold);
  const templateKeys = new Set(
    stripped.map((edge) => JSON.stringify([edge.target, edge.domContext]))
  );
  if (options.stripBoilerplate && stripped.length > 0) {
    options.logger?.(
      `Stripped ${stripped.length} boilerplate target/context pair(s) at >${threshold * 100}% of ${input.pages.length} crawled pages: ${stripped.map((edge) => `${edge.target} (${edge.domContext}, ${(edge.pageShare * 100).toFixed(1)}%)`).join(', ')}`
    );
  }

  // DirectedGraph is simple, so retain observation multiplicity as edge weight.
  for (const link of resolvedLinks) {
    if (
      options.stripBoilerplate &&
      templateKeys.has(JSON.stringify([link.target, link.domContext]))
    )
      continue;
    if (graph.hasEdge(link.source, link.target)) {
      graph.updateEdgeAttribute(
        link.source,
        link.target,
        'occurrences',
        (count) => (count as number) + 1
      );
    } else {
      graph.addDirectedEdge(link.source, link.target, { occurrences: 1 });
    }
  }

  return {
    graph,
    homepage: input.canonicalMap.get(input.homepageRaw),
    strippedTemplateEdges: stripped,
  };
}

export function computePageMetrics(graph: DirectedGraph, homepage?: string): PageMetric[] {
  const ranks = pagerank(graph, { alpha: 0.85, tolerance: 1e-6, getEdgeWeight: null });
  const depths =
    homepage && graph.hasNode(homepage) ? bfsDepths(graph, homepage) : new Map<string, number>();
  const harmonic = harmonicCentrality(graph);
  return graph.nodes().map((urlCanonical) => ({
    urlCanonical,
    pagerank: ranks[urlCanonical] ?? 0,
    harmonic: harmonic[urlCanonical] ?? 0,
    depth: depths.get(urlCanonical) ?? null,
    // Every simple graph edge has one distinct source; occurrences preserves the
    // raw-link count needed for inDegree.
    inDegree: graph
      .inEdges(urlCanonical)
      .reduce((total, edge) => total + (graph.getEdgeAttribute(edge, 'occurrences') as number), 0),
    uniqueInDegree: graph.inDegree(urlCanonical),
  }));
}

function bfsDepths(graph: DirectedGraph, homepage: string): Map<string, number> {
  const depths = new Map([[homepage, 0]]);
  const queue = [homepage];
  for (let index = 0; index < queue.length; index += 1) {
    const node = queue[index]!;
    const depth = depths.get(node)!;
    for (const next of graph.outNeighbors(node)) {
      if (!depths.has(next)) {
        depths.set(next, depth + 1);
        queue.push(next);
      }
    }
  }
  return depths;
}

// Harmonic centrality is chosen over closeness because it is well-defined for
// unreachable nodes (Boldi & Vigna, Axioms for Centrality, 2014).
export function harmonicCentrality(graph: DirectedGraph): Record<string, number> {
  const scores: Record<string, number> = {};
  for (const source of graph.nodes()) {
    const distances = bfsDepths(graph, source);
    let score = 0;
    for (const [target, distance] of distances) {
      if (target !== source && distance > 0) score += 1 / distance;
    }
    scores[source] = score;
  }
  return scores;
}

export function reconcileOrphans(
  input: GraphInput,
  graph: DirectedGraph,
  homepage?: string
): OrphanReconciliation {
  const reachable =
    homepage && graph.hasNode(homepage)
      ? new Set(bfsDepths(graph, homepage).keys())
      : new Set<string>();
  const canonicalEvents = (input.discoveryEvents ?? [])
    .map((event) => ({ ...event, canonical: input.canonicalMap.get(event.urlRaw) }))
    .filter((event): event is StoredDiscoveryEvent & { canonical: string } =>
      Boolean(event.canonical)
    );
  const nonLinkDiscovered = new Set(
    canonicalEvents
      .filter((event) => event.channel !== 'link_graph')
      .map((event) => event.canonical)
  );
  const orphans = new Set([...nonLinkDiscovered].filter((url) => !reachable.has(url)));
  const seen = new Set<string>();
  const seenOrphans = new Set<string>();
  const marginalYield = Object.fromEntries(
    NON_LINK_CHANNELS.map((channel) => [channel, 0])
  ) as OrphanReconciliation['marginalYield'];
  const marginalOrphanYield = Object.fromEntries(
    NON_LINK_CHANNELS.map((channel) => [channel, 0])
  ) as OrphanReconciliation['marginalOrphanYield'];
  for (const channel of NON_LINK_CHANNELS) {
    for (const event of canonicalEvents) {
      if (event.channel === channel && !seen.has(event.canonical)) {
        seen.add(event.canonical);
        marginalYield[channel] += 1;
      }
      if (
        event.channel === channel &&
        !reachable.has(event.canonical) &&
        !seenOrphans.has(event.canonical)
      ) {
        seenOrphans.add(event.canonical);
        marginalOrphanYield[channel] += 1;
      }
    }
  }
  return { reachable, nonLinkDiscovered, orphans, marginalYield, marginalOrphanYield };
}

export interface PersistedGraphAnalysis extends GraphBuildResult {
  analysisRunId: number;
  metrics: PageMetric[];
  orphanReconciliation: OrphanReconciliation;
}

/** Loads only persisted observations/canonical mappings, derives, and persists one analysis run. */
export async function buildGraph(
  db: Database,
  crawlId: number,
  policyId: PolicyId,
  options: GraphOptions = {}
): Promise<PersistedGraphAnalysis> {
  const [crawl] = await db.select().from(crawls).where(eq(crawls.id, crawlId));
  if (!crawl) throw new Error(`Crawl ${crawlId} does not exist.`);
  const [pages, links, mappings, events] = await Promise.all([
    db
      .select({ id: pageObservations.id, urlRaw: pageObservations.urlRaw })
      .from(pageObservations)
      .where(eq(pageObservations.crawlId, crawlId)),
    db
      .select({
        sourcePageId: linkObservations.sourcePageId,
        resolvedUrl: linkObservations.resolvedUrl,
        domContext: linkObservations.domContext,
      })
      .from(linkObservations)
      .where(eq(linkObservations.crawlId, crawlId)),
    db
      .select({ urlRaw: canonicalMaps.urlRaw, urlCanonical: canonicalMaps.urlCanonical })
      .from(canonicalMaps)
      .where(and(eq(canonicalMaps.crawlId, crawlId), eq(canonicalMaps.policyId, policyId))),
    db
      .select({ urlRaw: discoveryEvents.urlRaw, channel: discoveryEvents.channel })
      .from(discoveryEvents)
      .where(eq(discoveryEvents.crawlId, crawlId)),
  ]);
  const homepageRaw = extractHomepageRaw(crawl.config);
  const input: GraphInput = {
    homepageRaw,
    pages,
    links,
    canonicalMap: new Map(mappings.map((row) => [row.urlRaw, row.urlCanonical])),
    discoveryEvents: events,
  };
  const result = buildGraphFromStoredObservations(input, options);
  const metrics = computePageMetrics(result.graph, result.homepage);
  const orphanReconciliation = reconcileOrphans(input, result.graph, result.homepage);
  const [analysisRun] = await db
    .insert(analysisRuns)
    .values({ crawlId, policyId, boilerplateStripped: options.stripBoilerplate ?? false })
    .returning();
  if (!analysisRun) throw new Error('Insert into analysis_runs returned no row.');
  if (metrics.length > 0)
    await db
      .insert(pageMetrics)
      .values(metrics.map((metric) => ({ ...metric, analysisRunId: analysisRun.id })));
  return { ...result, analysisRunId: analysisRun.id, metrics, orphanReconciliation };
}

function extractHomepageRaw(config: unknown): string {
  if (
    typeof config === 'object' &&
    config !== null &&
    'seedUrl' in config &&
    typeof config.seedUrl === 'string'
  )
    return config.seedUrl;
  throw new Error('Crawl config has no string seedUrl; cannot compute homepage depth.');
}
