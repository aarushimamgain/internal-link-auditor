// End-to-end analysis of one crawl: stored raw observations in, per-policy
// metrics + flagged pages + ranked link fixes out. Pure: the caller loads
// rows and persists results. Canonicalisation happens HERE, over stored rows,
// never in the crawler (see CLAUDE.md).

import { POLICIES } from '../canonicalisation/policies.js';
import type { PageContext, Policy, RedirectHop } from '../canonicalisation/types.js';
import {
  buildGraphFromStoredObservations,
  computePageMetrics,
  type GraphInput,
  type PageMetric,
  type PolicyId,
  type StoredLinkObservation,
} from '../graph/index.js';
import { PrioritiserCache, prioritise, type Recommendation } from '../scoring/index.js';

export interface AnalysisPage {
  id: number;
  urlRaw: string;
  relCanonical: string | null;
  redirectChain: RedirectHop[] | null;
  bodyText: string | null;
}

export interface AnalysisInput {
  homepageRaw: string;
  pages: AnalysisPage[];
  links: StoredLinkObservation[];
}

export type FlagReason = 'unreachable' | 'over-deep' | 'authority-starved';

export interface FlagOptions {
  /** A page deeper than this many clicks from the homepage is over-deep. */
  maxDepth: number;
  /** Pages at or below this PageRank quantile are authority-starved. */
  starvedQuantile: number;
}

// Decided 2026-12-03 (see docs/DECISIONS.md): depth > 3 mirrors the common
// three-click guideline; the bottom PageRank quartile mirrors the
// prioritiser's top-quartile donor rule.
export const DEFAULT_FLAG_OPTIONS: FlagOptions = { maxDepth: 3, starvedQuantile: 0.25 };

export interface PolicyResult {
  policyId: PolicyId;
  canonicalMap: Map<string, string>;
  homepage: string | undefined;
  metrics: PageMetric[];
  flags: Map<string, FlagReason[]>;
  recommendations: Recommendation[];
}

export interface MergedRecommendation extends Recommendation {
  /** Policies under which this exact donor -> target fix was proposed. */
  policies: PolicyId[];
  /** Target's baseline PageRank under the policy that scored highest. */
  targetPagerank: number;
  /** deltaPr relative to the target's baseline PageRank. */
  relativeGain: number;
  reasons: FlagReason[];
}

/** Canonical URL for every raw URL seen in pages or links, under one policy. */
export function canonicalMapFor(
  policy: Policy,
  pages: readonly Pick<AnalysisPage, 'urlRaw' | 'relCanonical' | 'redirectChain'>[],
  links: readonly Pick<StoredLinkObservation, 'resolvedUrl'>[]
): Map<string, string> {
  const context = new Map<string, PageContext>(
    pages.map((p) => [
      p.urlRaw,
      { relCanonical: p.relCanonical, redirectChain: p.redirectChain ?? undefined },
    ])
  );
  const map = new Map<string, string>();
  const raws = new Set([...pages.map((p) => p.urlRaw), ...links.map((l) => l.resolvedUrl)]);
  for (const raw of raws) map.set(raw, policy.apply(raw, context.get(raw) ?? {}));
  return map;
}

/**
 * Pages that need more internal links, and why. The homepage is never
 * flagged. Ties at the starvation cut-off are all flagged, so on sites with
 * many identical template pages more than the quantile may be flagged.
 */
export function flagTargets(
  metrics: readonly PageMetric[],
  homepage: string | undefined,
  options: FlagOptions = DEFAULT_FLAG_OPTIONS
): Map<string, FlagReason[]> {
  const flags = new Map<string, FlagReason[]>();
  if (metrics.length === 0) return flags;
  const ascending = metrics.map((m) => m.pagerank).sort((a, b) => a - b);
  const cutoff = ascending[Math.floor((ascending.length - 1) * options.starvedQuantile)]!;
  for (const m of metrics) {
    if (m.urlCanonical === homepage) continue;
    const reasons: FlagReason[] = [];
    if (m.depth === null) reasons.push('unreachable');
    else if (m.depth > options.maxDepth) reasons.push('over-deep');
    if (m.pagerank <= cutoff) reasons.push('authority-starved');
    if (reasons.length > 0) flags.set(m.urlCanonical, reasons);
  }
  return flags;
}

/**
 * Runs the whole pipeline under every policy. Confidence(t) is the share of
 * the six policies under which t is flagged at all (CLAUDE.md).
 */
export function analyseCrawl(
  input: AnalysisInput,
  options: FlagOptions = DEFAULT_FLAG_OPTIONS,
  policies: readonly Policy[] = POLICIES
): PolicyResult[] {
  const graphPages = input.pages.map((p) => ({ id: p.id, urlRaw: p.urlRaw }));
  const staged = policies.map((policy) => {
    const canonicalMap = canonicalMapFor(policy, input.pages, input.links);
    const graphInput: GraphInput = {
      homepageRaw: input.homepageRaw,
      pages: graphPages,
      links: input.links,
      canonicalMap,
    };
    const { graph, homepage } = buildGraphFromStoredObservations(graphInput);
    const metrics = computePageMetrics(graph, homepage);
    const flags = flagTargets(metrics, homepage, options);
    // Several raw URLs can share a canonical URL; the first fetched page's
    // text stands for it. Pages with no stored text contribute an empty
    // document (similarity 0) rather than aborting the whole analysis.
    const bodyTextByUrl = new Map<string, string>();
    for (const p of input.pages) {
      const canonical = canonicalMap.get(p.urlRaw);
      if (canonical && !bodyTextByUrl.has(canonical))
        bodyTextByUrl.set(canonical, p.bodyText ?? '');
    }
    for (const node of graph.nodes()) if (!bodyTextByUrl.has(node)) bodyTextByUrl.set(node, '');
    return {
      policyId: policy.id as PolicyId,
      canonicalMap,
      homepage,
      metrics,
      flags,
      graphInput,
      bodyTextByUrl,
    };
  });

  const flaggedCounts = new Map<string, number>();
  for (const s of staged)
    for (const target of s.flags.keys())
      flaggedCounts.set(target, (flaggedCounts.get(target) ?? 0) + 1);

  return staged.map((s) => {
    const confidenceByTarget = new Map(
      [...s.flags.keys()].map((t) => [t, (flaggedCounts.get(t) ?? 0) / staged.length])
    );
    const { recommendations } = prioritise(
      {
        graphInput: s.graphInput,
        bodyTextByUrl: s.bodyTextByUrl,
        flaggedTargets: new Set(s.flags.keys()),
        confidenceByTarget,
      },
      new PrioritiserCache()
    );
    return {
      policyId: s.policyId,
      canonicalMap: s.canonicalMap,
      homepage: s.homepage,
      metrics: s.metrics,
      flags: s.flags,
      recommendations,
    };
  });
}

/**
 * The six policies largely propose the same fixes; collapse them to one row
 * per donor -> target, keeping the highest-priority scoring and recording
 * which policies proposed it.
 */
export function mergeRecommendations(
  results: readonly Pick<PolicyResult, 'policyId' | 'metrics' | 'flags' | 'recommendations'>[],
  /** Maps a policy's canonical URL to a shared form (e.g. its P5 form) so the
   * same page spelled differently by different policies merges into one row. */
  unify: (policyId: PolicyId, url: string) => string = (_policy, url) => url
): MergedRecommendation[] {
  const merged = new Map<string, MergedRecommendation>();
  for (const r of results) {
    const pr = new Map(r.metrics.map((m) => [m.urlCanonical, m.pagerank]));
    for (const raw of r.recommendations) {
      const rec = {
        ...raw,
        donor: unify(r.policyId, raw.donor),
        target: unify(r.policyId, raw.target),
      };
      const key = `${rec.donor}\0${rec.target}`;
      const existing = merged.get(key);
      if (existing) {
        if (!existing.policies.includes(r.policyId)) existing.policies.push(r.policyId);
        if (rec.priority <= existing.priority) continue;
      }
      const targetPagerank = pr.get(raw.target) ?? 0;
      merged.set(key, {
        ...rec,
        policies: existing ? existing.policies : [r.policyId],
        targetPagerank,
        relativeGain: targetPagerank > 0 ? rec.deltaPr / targetPagerank : 0,
        reasons: r.flags.get(raw.target) ?? [],
      });
    }
  }
  return [...merged.values()].sort((a, b) => b.priority - a.priority);
}

/**
 * Builds a `unify` function for mergeRecommendations from per-policy
 * canonical maps (raw -> canonical): each policy's canonical URL is mapped to
 * the canonical URL the reference policy gives the same raw URL.
 */
export function unifierFromCanonicalMaps(
  maps: ReadonlyMap<PolicyId, ReadonlyMap<string, string>>,
  reference: PolicyId = 'P5'
): (policyId: PolicyId, url: string) => string {
  const ref = maps.get(reference);
  const lookup = new Map<PolicyId, Map<string, string>>();
  if (ref)
    for (const [policyId, map] of maps) {
      const toRef = new Map<string, string>();
      for (const [raw, canonical] of map) {
        const target = ref.get(raw);
        if (target !== undefined && !toRef.has(canonical)) toRef.set(canonical, target);
      }
      lookup.set(policyId, toRef);
    }
  return (policyId, url) => lookup.get(policyId)?.get(url) ?? url;
}
