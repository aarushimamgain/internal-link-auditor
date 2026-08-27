import { describe, expect, it } from 'vitest';
import { parseRobotsTxt } from './robots.js';

const UA = 'InternalLinkAuditor/0.1 (+https://github.com/aarushimamgain/internal-link-auditor)';

describe('parseRobotsTxt', () => {
  it('allows everything when there is no matching group', () => {
    const policy = parseRobotsTxt('User-agent: SomeOtherBot\nDisallow: /\n', UA);
    expect(policy.isAllowed('/anything')).toBe(true);
  });

  it('matches our product token specifically over the wildcard group', () => {
    const text = [
      'User-agent: *',
      'Disallow: /',
      '',
      'User-agent: InternalLinkAuditor',
      'Disallow: /admin',
    ].join('\n');
    const policy = parseRobotsTxt(text, UA);
    expect(policy.isAllowed('/blog/post')).toBe(true);
    expect(policy.isAllowed('/admin')).toBe(false);
  });

  it('falls back to the wildcard group when no specific group matches', () => {
    const policy = parseRobotsTxt('User-agent: *\nDisallow: /private\n', UA);
    expect(policy.isAllowed('/private/page')).toBe(false);
    expect(policy.isAllowed('/public')).toBe(true);
  });

  it('lets the longer, more specific rule win regardless of order', () => {
    const policy = parseRobotsTxt('User-agent: *\nDisallow: /blog\nAllow: /blog/open\n', UA);
    expect(policy.isAllowed('/blog/secret')).toBe(false);
    expect(policy.isAllowed('/blog/open/post')).toBe(true);
  });

  it('supports a wildcard in the middle of a pattern', () => {
    const policy = parseRobotsTxt('User-agent: *\nDisallow: /*.pdf\n', UA);
    expect(policy.isAllowed('/files/report.pdf')).toBe(false);
    expect(policy.isAllowed('/files/report.html')).toBe(true);
  });

  it('supports a $ end-of-string anchor', () => {
    const policy = parseRobotsTxt('User-agent: *\nDisallow: /page$\n', UA);
    expect(policy.isAllowed('/page')).toBe(false);
    expect(policy.isAllowed('/page/nested')).toBe(true);
  });

  it('treats an empty Disallow value as "allow everything"', () => {
    const policy = parseRobotsTxt('User-agent: *\nDisallow:\n', UA);
    expect(policy.isAllowed('/anything')).toBe(true);
  });

  it('parses Crawl-delay in seconds', () => {
    const policy = parseRobotsTxt('User-agent: *\nCrawl-delay: 2\n', UA);
    expect(policy.crawlDelaySeconds).toBe(2);
  });

  it('leaves crawlDelaySeconds undefined when not specified', () => {
    const policy = parseRobotsTxt('User-agent: *\nDisallow: /x\n', UA);
    expect(policy.crawlDelaySeconds).toBeUndefined();
  });

  it('collects Sitemap directives regardless of which group they appear near', () => {
    const text = [
      'Sitemap: https://example.com/sitemap.xml',
      'User-agent: *',
      'Disallow:',
      'Sitemap: https://example.com/sitemap-news.xml',
    ].join('\n');
    const policy = parseRobotsTxt(text, UA);
    expect(policy.sitemaps).toEqual([
      'https://example.com/sitemap.xml',
      'https://example.com/sitemap-news.xml',
    ]);
  });

  it('ignores comments and blank lines', () => {
    const text = ['# comment', '', 'User-agent: *', '# another comment', 'Disallow: /x', ''].join(
      '\n'
    );
    const policy = parseRobotsTxt(text, UA);
    expect(policy.isAllowed('/x')).toBe(false);
    expect(policy.isAllowed('/y')).toBe(true);
  });

  it('starts a new group when User-agent reappears after rules, and merges rules from both', () => {
    const text = ['User-agent: *', 'Disallow: /a', 'User-agent: *', 'Disallow: /b'].join('\n');
    const policy = parseRobotsTxt(text, UA);
    // Two separate "*" groups (a fresh one starts once a rule has been seen)
    // both match our lookup, so per RFC 9309 their rules are combined.
    expect(policy.isAllowed('/a')).toBe(false);
    expect(policy.isAllowed('/b')).toBe(false);
    expect(policy.isAllowed('/c')).toBe(true);
  });

  it('treats an empty robots.txt as allow-all', () => {
    const policy = parseRobotsTxt('', UA);
    expect(policy.isAllowed('/anything')).toBe(true);
    expect(policy.sitemaps).toEqual([]);
  });
});
