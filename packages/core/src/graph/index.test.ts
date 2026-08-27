import { describe, expect, it, vi } from 'vitest';
import {
  buildGraphFromStoredObservations,
  computePageMetrics,
  reconcileOrphans,
  type GraphInput,
} from './index.js';

const home = 'https://example.test/';
const about = 'https://example.test/about';
const products = 'https://example.test/products';
const orphan = 'https://example.test/orphan';

function fixture(): GraphInput {
  return {
    homepageRaw: home,
    pages: [
      { id: 1, urlRaw: home },
      { id: 2, urlRaw: about },
      { id: 3, urlRaw: products },
      { id: 4, urlRaw: orphan },
    ],
    links: [
      { sourcePageId: 1, resolvedUrl: about, domContext: 'main' },
      { sourcePageId: 1, resolvedUrl: products, domContext: 'nav' },
      { sourcePageId: 2, resolvedUrl: products, domContext: 'nav' },
      { sourcePageId: 2, resolvedUrl: products, domContext: 'nav' },
      { sourcePageId: 3, resolvedUrl: products, domContext: 'nav' },
    ],
    canonicalMap: new Map([
      [home, home],
      [about, about],
      [products, products],
      [orphan, orphan],
    ]),
    discoveryEvents: [
      { urlRaw: orphan, channel: 'xml_sitemap' },
      { urlRaw: orphan, channel: 'rss_atom' },
      { urlRaw: products, channel: 'html_sitemap' },
    ],
  };
}

describe('graph construction', () => {
  it('derives nodes and aggregated edges exclusively from mapped observations', () => {
    const result = buildGraphFromStoredObservations(fixture());
    expect(result.graph.order).toBe(4);
    expect(result.graph.size).toBe(4);
    expect(result.graph.getEdgeAttribute(about, products, 'occurrences')).toBe(2);
  });

  it('strips target/context pairs found on more than the configurable page share', () => {
    const logger = vi.fn();
    const result = buildGraphFromStoredObservations(fixture(), {
      stripBoilerplate: true,
      boilerplateThreshold: 0.7,
      logger,
    });
    expect(result.strippedTemplateEdges).toEqual([
      expect.objectContaining({
        target: products,
        domContext: 'nav',
        sourcePageCount: 3,
        pageShare: 0.75,
      }),
    ]);
    expect(result.graph.hasEdge(home, products)).toBe(false);
    expect(logger).toHaveBeenCalledWith(expect.stringContaining('Stripped 1 boilerplate'));
  });

  it('computes the requested metrics including unreachable-node-safe depth', () => {
    const { graph, homepage } = buildGraphFromStoredObservations(fixture());
    const metrics = new Map(
      computePageMetrics(graph, homepage).map((metric) => [metric.urlCanonical, metric])
    );
    expect(metrics.get(home)?.depth).toBe(0);
    expect(metrics.get(products)?.depth).toBe(1);
    expect(metrics.get(orphan)?.depth).toBeNull();
    expect(metrics.get(products)?.inDegree).toBe(4);
    expect(metrics.get(products)?.uniqueInDegree).toBe(3);
    expect(metrics.get(orphan)?.harmonic).toBe(0);
    expect([...metrics.values()].reduce((sum, metric) => sum + metric.pagerank, 0)).toBeCloseTo(
      1,
      6
    );
  });

  it('reconciles non-link discovery channels and reports each marginal yield', () => {
    const input = fixture();
    const { graph, homepage } = buildGraphFromStoredObservations(input);
    const report = reconcileOrphans(input, graph, homepage);
    expect(report.orphans).toEqual(new Set([orphan]));
    expect(report.marginalYield).toMatchObject({ xml_sitemap: 1, rss_atom: 0, html_sitemap: 1 });
    expect(report.marginalOrphanYield).toMatchObject({
      xml_sitemap: 1,
      rss_atom: 0,
      html_sitemap: 0,
    });
  });
});
