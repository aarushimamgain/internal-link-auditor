import { describe, expect, it } from 'vitest';
import { P0, P1 } from '../canonicalisation/policies.js';
import type { PageMetric } from '../graph/index.js';
import {
  analyseCrawl,
  canonicalMapFor,
  flagTargets,
  mergeRecommendations,
  unifierFromCanonicalMaps,
  type AnalysisInput,
} from './index.js';

const metric = (url: string, pagerank: number, depth: number | null): PageMetric => ({
  urlCanonical: url,
  pagerank,
  harmonic: 0,
  depth,
  inDegree: 0,
  uniqueInDegree: 0,
});

describe('canonicalMapFor', () => {
  it('maps every page and link URL, leaving raw observations untouched', () => {
    const pages = [{ urlRaw: 'https://s.test/a/', relCanonical: null, redirectChain: null }];
    const links = [{ resolvedUrl: 'https://s.test/b' }];
    const p0 = canonicalMapFor(P0, pages, links);
    const p1 = canonicalMapFor(P1, pages, links);
    expect([...p0.keys()]).toEqual(['https://s.test/a/', 'https://s.test/b']);
    expect(p0.get('https://s.test/a/')).toBe('https://s.test/a/');
    expect(p1.get('https://s.test/a/')).toBe('https://s.test/a');
  });
});

describe('flagTargets', () => {
  const home = 'https://s.test/';
  it('flags over-deep, unreachable and bottom-quartile pages, never the homepage', () => {
    const flags = flagTargets(
      [
        metric(home, 0.01, 0),
        metric('https://s.test/deep', 0.3, 4),
        metric('https://s.test/ok', 0.3, 3),
        metric('https://s.test/lost', 0.3, null),
        metric('https://s.test/weak', 0.05, 1),
      ],
      home
    );
    expect(flags.get('https://s.test/deep')).toEqual(['over-deep']);
    expect(flags.get('https://s.test/lost')).toEqual(['unreachable']);
    expect(flags.get('https://s.test/weak')).toEqual(['authority-starved']);
    expect(flags.has('https://s.test/ok')).toBe(false);
    expect(flags.has(home)).toBe(false);
  });
  it('treats depth exactly at the limit as fine', () => {
    const flags = flagTargets([metric(home, 0.5, 0), metric('https://s.test/x', 0.6, 3)], home, {
      maxDepth: 3,
      starvedQuantile: 0,
    });
    expect(flags.size).toBe(0);
  });
  it('returns nothing for an empty graph', () => {
    expect(flagTargets([], undefined).size).toBe(0);
  });
});

describe('analyseCrawl', () => {
  // home -> hub -> {a, b}; hub -> deep1 -> deep2 -> deep3 -> target.
  // target is 5 clicks deep and topically matches /guide, a shallow page.
  // guide has no out-links: donors must link out less than the median page.
  const u = (p: string) => `https://s.test/${p}`;
  const names = ['', 'hub', 'guide', 'a', 'b', 'deep1', 'deep2', 'deep3', 'target'];
  const text: Record<string, string> = {
    '': 'welcome home',
    hub: 'index of sections',
    guide: 'kubernetes deployment guide helm charts',
    a: 'cooking recipes pasta',
    b: 'gardening tomatoes soil',
    deep1: 'archive page one',
    deep2: 'archive page two',
    deep3: 'archive page three',
    target: 'advanced kubernetes helm charts deployment',
  };
  const edges: [string, string][] = [
    ['', 'hub'],
    ['', 'guide'],
    ['hub', 'a'],
    ['hub', 'b'],
    ['hub', 'deep1'],
    ['deep1', 'deep2'],
    ['deep2', 'deep3'],
    ['deep3', 'target'],
    ['a', ''],
    ['b', ''],
    ['target', ''],
  ];
  const input: AnalysisInput = {
    homepageRaw: u(''),
    pages: names.map((n, i) => ({
      id: i + 1,
      urlRaw: u(n),
      relCanonical: null,
      redirectChain: null,
      bodyText: text[n]!,
    })),
    links: edges.map(([s, t]) => ({
      sourcePageId: names.indexOf(s) + 1,
      resolvedUrl: u(t),
      domContext: 'main',
    })),
  };

  it('flags the deep page under every policy and proposes the topical donor', () => {
    const results = analyseCrawl(input);
    expect(results.map((r) => r.policyId)).toEqual(['P0', 'P1', 'P2', 'P3', 'P4', 'P5']);
    for (const r of results) expect(r.flags.get(u('target'))).toContain('over-deep');
    const merged = mergeRecommendations(results);
    const top = merged.find((m) => m.target === u('target'));
    expect(top?.donor).toBe(u('guide'));
    expect(top?.confidence).toBe(1);
    expect(top?.deltaPr).toBeGreaterThan(0);
    expect(top?.reasons).toContain('over-deep');
  });

  it('merges identical fixes across policies into one row', () => {
    const merged = mergeRecommendations(analyseCrawl(input));
    const keys = merged.map((m) => `${m.donor}>${m.target}`);
    expect(new Set(keys).size).toBe(keys.length);
    const top = merged.find((m) => m.target === u('target'))!;
    expect(top.policies).toHaveLength(6);
  });

  it('produces no fixes when no page text was stored', () => {
    const noText = { ...input, pages: input.pages.map((p) => ({ ...p, bodyText: null })) };
    expect(mergeRecommendations(analyseCrawl(noText))).toEqual([]);
  });
});

describe('unifierFromCanonicalMaps', () => {
  it('merges the same page spelled differently by different policies', () => {
    const raw = 'https://s.test/book/index.html';
    const maps = new Map([
      ['P0' as const, new Map([[raw, raw]])],
      ['P5' as const, new Map([[raw, 'https://s.test/book/']])],
    ]);
    const unify = unifierFromCanonicalMaps(maps);
    expect(unify('P0', raw)).toBe('https://s.test/book/');
    expect(unify('P0', 'https://s.test/unknown')).toBe('https://s.test/unknown');
    const rec = (target: string) => ({
      donor: 'https://s.test/',
      target,
      similarity: 0.5,
      deltaPr: 0.01,
      importance: 1,
      confidence: 1,
      effort: 'low' as const,
      priority: 1,
    });
    const merged = mergeRecommendations(
      [
        { policyId: 'P0', metrics: [], flags: new Map(), recommendations: [rec(raw)] },
        {
          policyId: 'P5',
          metrics: [],
          flags: new Map(),
          recommendations: [rec('https://s.test/book/')],
        },
      ],
      unify
    );
    expect(merged).toHaveLength(1);
    expect(merged[0]!.policies).toEqual(['P0', 'P5']);
  });
});
