import { describe, expect, it } from 'vitest';
import { diffPolicies } from './diff.js';
import { P0, P3 } from './policies.js';

describe('diffPolicies', () => {
  it('reports zero collapse and no divergence when comparing a policy to itself', () => {
    const urls = ['https://example.com/a', 'https://example.com/b', 'https://example.com/c'];
    const result = diffPolicies(urls, P0, P0);

    expect(result.totalUrls).toBe(3);
    expect(result.policyA.uniqueCanonical).toBe(3);
    expect(result.policyA.collapsed).toBe(0);
    expect(result.policyB.uniqueCanonical).toBe(3);
    expect(result.policyB.collapsed).toBe(0);
    expect(result.divergent).toHaveLength(0);
  });

  it('counts duplicate raw URLs as a collapse under any policy', () => {
    const urls = ['https://example.com/a', 'https://example.com/a', 'https://example.com/b'];
    const result = diffPolicies(urls, P0, P0);

    expect(result.totalUrls).toBe(3);
    expect(result.policyA.uniqueCanonical).toBe(2);
    expect(result.policyA.collapsed).toBe(1);
  });

  it('shows P3 collapsing tracking-param variants that P0 keeps distinct', () => {
    const urls = [
      'https://example.com/p?utm_source=newsletter',
      'https://example.com/p?utm_source=twitter',
      'https://example.com/p',
    ];
    const result = diffPolicies(urls, P0, P3);

    // P0 only strips scheme/host/port/encoding — three different query
    // strings stay three distinct canonical URLs.
    expect(result.policyA.uniqueCanonical).toBe(3);
    expect(result.policyA.collapsed).toBe(0);

    // P3 strips utm_source — all three collapse to the same canonical URL.
    expect(result.policyB.uniqueCanonical).toBe(1);
    expect(result.policyB.collapsed).toBe(2);
  });

  it('lists every raw URL where the two policies disagree, and only those', () => {
    const urls = ['https://example.com/p?utm_source=x', 'https://example.com/plain'];
    const result = diffPolicies(urls, P0, P3);

    expect(result.divergent).toHaveLength(1);
    expect(result.divergent[0]).toMatchObject({
      rawUrl: 'https://example.com/p?utm_source=x',
      canonicalA: 'https://example.com/p?utm_source=x',
      canonicalB: 'https://example.com/p',
    });
  });

  it('handles an empty URL list', () => {
    const result = diffPolicies([], P0, P3);

    expect(result.totalUrls).toBe(0);
    expect(result.policyA.uniqueCanonical).toBe(0);
    expect(result.policyA.collapsed).toBe(0);
    expect(result.divergent).toHaveLength(0);
  });
});
