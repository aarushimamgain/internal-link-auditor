import type { Policy } from './types.js';

export interface PolicyCollapseSummary {
  id: string;
  /** Distinct canonical URLs this policy produced. */
  uniqueCanonical: number;
  /** How many raw URLs merged into an already-seen canonical URL. */
  collapsed: number;
}

export interface DivergentUrl {
  rawUrl: string;
  canonicalA: string;
  canonicalB: string;
}

export interface DiffPoliciesResult {
  totalUrls: number;
  policyA: PolicyCollapseSummary;
  policyB: PolicyCollapseSummary;
  /** Raw URLs where the two policies produced different canonical URLs. */
  divergent: DivergentUrl[];
}

/**
 * Compares how aggressively two policies collapse a list of raw URLs. Every
 * URL is canonicalised with an empty PageContext — this is a fair, direct
 * comparison of the policies' own rules, but it means P5's declared-canonical
 * and redirect-chain behaviour can't show up here (nothing to honour or
 * follow without a real PageContext per URL).
 */
export function diffPolicies(
  rawUrls: string[],
  policyA: Policy,
  policyB: Policy
): DiffPoliciesResult {
  const results = rawUrls.map((rawUrl) => ({
    rawUrl,
    canonicalA: policyA.apply(rawUrl, {}),
    canonicalB: policyB.apply(rawUrl, {}),
  }));

  const uniqueA = new Set(results.map((r) => r.canonicalA)).size;
  const uniqueB = new Set(results.map((r) => r.canonicalB)).size;

  const divergent = results
    .filter((r) => r.canonicalA !== r.canonicalB)
    .map(({ rawUrl, canonicalA, canonicalB }) => ({ rawUrl, canonicalA, canonicalB }));

  return {
    totalUrls: rawUrls.length,
    policyA: { id: policyA.id, uniqueCanonical: uniqueA, collapsed: rawUrls.length - uniqueA },
    policyB: { id: policyB.id, uniqueCanonical: uniqueB, collapsed: rawUrls.length - uniqueB },
    divergent,
  };
}
