import { describe, expect, it } from 'vitest';
import { HostRateLimiter } from './rateLimiter.js';

describe('HostRateLimiter', () => {
  it('spaces successive requests to the same host by at least minDelayMs', async () => {
    const limiter = new HostRateLimiter();
    const timestamps: number[] = [];

    for (let i = 0; i < 3; i++) {
      const release = await limiter.acquire('example.com', 150, 1);
      timestamps.push(Date.now());
      release();
    }

    // Real-timer test: assert well under the 150ms target to absorb
    // scheduler jitter, not exact precision.
    expect(timestamps[1]! - timestamps[0]!).toBeGreaterThanOrEqual(120);
    expect(timestamps[2]! - timestamps[1]!).toBeGreaterThanOrEqual(120);
  });

  it('never lets more than concurrencyPerHost requests be active at once', async () => {
    const limiter = new HostRateLimiter();
    let active = 0;
    let maxActive = 0;

    const run = async () => {
      const release = await limiter.acquire('example.com', 0, 2);
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 20));
      active -= 1;
      release();
    };

    await Promise.all([run(), run(), run(), run()]);
    expect(maxActive).toBeLessThanOrEqual(2);
  });

  it('rate-limits each host independently', async () => {
    const limiter = new HostRateLimiter();
    const start = Date.now();

    const releaseA = await limiter.acquire('a.com', 300, 1);
    releaseA();
    const releaseB = await limiter.acquire('b.com', 300, 1);
    releaseB();

    // Two different hosts shouldn't wait on each other's delay — both are
    // first-time (wait=0) acquisitions, so this should stay well under the
    // 300ms per-host floor even with scheduler jitter.
    expect(Date.now() - start).toBeLessThan(150);
  });

  it("uses robots.txt's Crawl-delay when it's stricter than the floor", async () => {
    const limiter = new HostRateLimiter();
    limiter.setCrawlDelay('slow.com', 300);

    const release1 = await limiter.acquire('slow.com', 20, 1);
    release1();
    const start = Date.now();
    const release2 = await limiter.acquire('slow.com', 20, 1);
    release2();

    expect(Date.now() - start).toBeGreaterThanOrEqual(250);
  });

  it('uses the caller-supplied minDelayMs when it is stricter than any prior crawl-delay', async () => {
    const limiter = new HostRateLimiter();
    const release1 = await limiter.acquire('example.com', 0, 1);
    release1();
    const start = Date.now();
    const release2 = await limiter.acquire('example.com', 200, 1);
    release2();

    expect(Date.now() - start).toBeGreaterThanOrEqual(170);
  });
});
