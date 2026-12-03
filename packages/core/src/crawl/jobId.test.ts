import { describe, expect, it } from 'vitest';
import { crawlJobId } from './jobId.js';

describe('crawlJobId', () => {
  it('is deterministic for the same crawlId and url', () => {
    expect(crawlJobId(1, 'https://example.com/a')).toBe(crawlJobId(1, 'https://example.com/a'));
  });

  it('differs for different urls under the same crawl', () => {
    expect(crawlJobId(1, 'https://example.com/a')).not.toBe(crawlJobId(1, 'https://example.com/b'));
  });

  it('differs for the same url under different crawls', () => {
    expect(crawlJobId(1, 'https://example.com/a')).not.toBe(crawlJobId(2, 'https://example.com/a'));
  });

  it('embeds the crawlId as a literal prefix', () => {
    expect(crawlJobId(42, 'https://example.com/a')).toMatch(/^42-/);
  });

  it('never contains ":" (BullMQ rejects it in custom job IDs)', () => {
    expect(crawlJobId(7, 'https://example.com:8080/a?b=c')).not.toContain(':');
  });
});
