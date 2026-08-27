import { performance } from 'node:perf_hooks';
import { pagerank } from 'graphology-metrics/centrality/index.js';
import {
  buildGraphFromStoredObservations,
  computePageMetrics,
  type GraphInput,
  type PolicyId,
} from '../graph/index.js';

export type Effort = 'low' | 'medium' | 'high';
export interface Recommendation {
  donor: string;
  target: string;
  similarity: number;
  deltaPr: number;
  importance: number;
  confidence: number;
  effort: Effort;
  priority: number;
}
export interface PrioritiserInput {
  graphInput: GraphInput;
  bodyTextByUrl: ReadonlyMap<string, string>;
  flaggedTargets: ReadonlySet<string>;
  importanceByTarget?: ReadonlyMap<string, number>;
  confidenceByTarget?: ReadonlyMap<string, number>;
}
export interface PrioritisationResult {
  recommendations: Recommendation[];
  top10: string[];
  elapsedMs: number;
}
export const POLICY_IDS = ['P0', 'P1', 'P2', 'P3', 'P4', 'P5'] as const;
export interface PolicyAnalysis {
  policyId: PolicyId;
  prioritiserInput: Omit<PrioritiserInput, 'confidenceByTarget'>;
}
export interface AllPoliciesResult {
  recommendations: Recommendation[];
  top10: string[];
  elapsedMs: number;
  policyTimingsMs: Record<PolicyId, number>;
}

/** Cache this instance for one graph/corpus; simulations dominate the hot path. */
export class PrioritiserCache {
  private vectors?: Map<string, Map<string, number>>;
  private baseline?: Record<string, number>;
  private readonly similarity = new Map<string, number>();
  private readonly delta = new Map<string, number>();
  vectorsFor(text: ReadonlyMap<string, string>) {
    return (this.vectors ??= tfidf(text));
  }
  cosine(a: string, b: string, vectors: Map<string, Map<string, number>>) {
    const key = a < b ? `${a}\0${b}` : `${b}\0${a}`;
    const found = this.similarity.get(key);
    if (found !== undefined) return found;
    const value = cosine(vectors.get(a) ?? new Map(), vectors.get(b) ?? new Map());
    this.similarity.set(key, value);
    return value;
  }
  simulate(
    graph: ReturnType<typeof buildGraphFromStoredObservations>['graph'],
    donor: string,
    target: string
  ) {
    const key = `${donor}\0${target}`;
    const found = this.delta.get(key);
    if (found !== undefined) return found;
    const base =
      (this.baseline ??= pagerank(graph, { alpha: 0.85, tolerance: 1e-6, getEdgeWeight: null }))[
        target
      ] ?? 0;
    const clone = graph.copy();
    clone.addDirectedEdge(donor, target, { occurrences: 1 });
    const value =
      (pagerank(clone, { alpha: 0.85, tolerance: 1e-6, getEdgeWeight: null })[target] ?? 0) - base;
    this.delta.set(key, value);
    return value;
  }
}

export function prioritise(
  input: PrioritiserInput,
  cache = new PrioritiserCache()
): PrioritisationResult {
  const started = performance.now();
  const { graph, homepage } = buildGraphFromStoredObservations(input.graphInput);
  const metrics = computePageMetrics(graph, homepage);
  const metric = new Map(metrics.map((m) => [m.urlCanonical, m]));
  const vectors = cache.vectorsFor(input.bodyTextByUrl);
  const medianOut = median(graph.nodes().map((n) => graph.outDegree(n)));
  const topQuartile =
    [...metrics].sort((a, b) => b.pagerank - a.pagerank)[
      Math.max(0, Math.ceil(metrics.length / 4) - 1)
    ]?.pagerank ?? Infinity;
  const mean = metrics.reduce((sum, m) => sum + m.pagerank, 0) / Math.max(1, metrics.length);
  const recommendations: Recommendation[] = [];
  for (const target of input.flaggedTargets) {
    if (!graph.hasNode(target)) continue;
    if (!input.bodyTextByUrl.has(target))
      throw new Error(`No stored body text for ${target}; TF-IDF cannot be computed.`);
    const donors = graph
      .nodes()
      .filter(
        (donor) =>
          donor !== target && !graph.hasEdge(donor, target) && graph.outDegree(donor) < medianOut
      )
      .filter((donor) => {
        const m = metric.get(donor)!;
        return (m.depth !== null && m.depth <= 2) || m.pagerank >= topQuartile;
      })
      .map((donor) => ({ donor, similarity: cache.cosine(donor, target, vectors) }))
      .filter((x) => x.similarity >= 0.15)
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, 20);
    for (const { donor, similarity } of donors) {
      const deltaPr = cache.simulate(graph, donor, target);
      const importance = input.importanceByTarget?.get(target) ?? 1;
      const confidence = input.confidenceByTarget?.get(target) ?? 1;
      const effort: Effort = 'low';
      recommendations.push({
        donor,
        target,
        similarity,
        deltaPr,
        importance,
        confidence,
        effort,
        priority: priorityScore(deltaPr, mean, importance, confidence, effort),
      });
    }
  }
  recommendations.sort((a, b) => b.priority - a.priority);
  return {
    recommendations,
    top10: recommendations.slice(0, 10).map(formatRecommendation),
    elapsedMs: performance.now() - started,
  };
}
export function priorityScore(
  deltaPr: number,
  prMean: number,
  importance: number,
  confidence: number,
  effort: Effort
) {
  return prMean === 0
    ? 0
    : ((deltaPr / prMean) * importance * confidence) / { low: 1, medium: 2, high: 3 }[effort];
}
export function formatRecommendation(r: Recommendation) {
  return `Add a link from ${r.donor} to ${r.target}. Expected authority gain +${(r.deltaPr * 100).toFixed(1)}%. Confidence ${Math.round(r.confidence * 6)}/6 policies. Effort: ${r.effort}.`;
}
/**
 * Coordinates all six policy-specific analyses. The loader is deliberately
 * injected: core remains pure while the caller supplies persisted observations
 * and writes the resulting recommendations to its analysis_run.
 */
export async function runAllPolicies(
  crawlId: number,
  load: (crawlId: number, policyId: PolicyId) => Promise<PolicyAnalysis>
): Promise<AllPoliciesResult> {
  const started = performance.now();
  const analyses = await Promise.all(POLICY_IDS.map((policyId) => load(crawlId, policyId)));
  const flaggedCounts = new Map<string, number>();
  for (const analysis of analyses)
    for (const target of analysis.prioritiserInput.flaggedTargets)
      flaggedCounts.set(target, (flaggedCounts.get(target) ?? 0) + 1);
  const policyTimingsMs = {} as Record<PolicyId, number>;
  const recommendations: Recommendation[] = [];
  for (const analysis of analyses) {
    const begun = performance.now();
    const confidence = new Map(
      [...analysis.prioritiserInput.flaggedTargets].map((target) => [
        target,
        (flaggedCounts.get(target) ?? 0) / POLICY_IDS.length,
      ])
    );
    recommendations.push(
      ...prioritise({ ...analysis.prioritiserInput, confidenceByTarget: confidence })
        .recommendations
    );
    policyTimingsMs[analysis.policyId] = performance.now() - begun;
  }
  recommendations.sort((a, b) => b.priority - a.priority);
  const elapsedMs = performance.now() - started;
  if (elapsedMs > 180_000)
    console.warn(
      `Prioritisation for crawl ${crawlId} took ${(elapsedMs / 1000).toFixed(1)}s (>3 minutes); pause before optimising.`
    );
  return {
    recommendations,
    top10: recommendations.slice(0, 10).map(formatRecommendation),
    elapsedMs,
    policyTimingsMs,
  };
}
function median(values: number[]) {
  const a = [...values].sort((x, y) => x - y),
    m = Math.floor(a.length / 2);
  return a.length ? (a.length % 2 ? a[m]! : (a[m - 1]! + a[m]!) / 2) : 0;
}
function terms(text: string) {
  return text.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [];
}
function tfidf(texts: ReadonlyMap<string, string>) {
  const docs = new Map([...texts].map(([u, t]) => [u, terms(t)]));
  const df = new Map<string, number>();
  for (const ts of docs.values()) for (const t of new Set(ts)) df.set(t, (df.get(t) ?? 0) + 1);
  const out = new Map<string, Map<string, number>>();
  for (const [u, ts] of docs) {
    const counts = new Map<string, number>();
    for (const t of ts) counts.set(t, (counts.get(t) ?? 0) + 1);
    const v = new Map<string, number>();
    for (const [t, c] of counts)
      v.set(
        t,
        (c / Math.max(1, ts.length)) * (Math.log((docs.size + 1) / ((df.get(t) ?? 0) + 1)) + 1)
      );
    out.set(u, v);
  }
  return out;
}
function cosine(a: Map<string, number>, b: Map<string, number>) {
  let dot = 0,
    an = 0,
    bn = 0;
  for (const [t, x] of a) {
    an += x * x;
    dot += x * (b.get(t) ?? 0);
  }
  for (const x of b.values()) bn += x * x;
  return an === 0 || bn === 0 ? 0 : dot / Math.sqrt(an * bn);
}
