// Per-host token bucket + concurrency limiter. Concurrency bounds how many
// requests to a host can be in flight at once (so one slow response doesn't
// stall the whole crawl); the delay floor bounds how often we're allowed to
// *start* a new request to that host, independent of concurrency — this is
// what keeps us at >=500ms between requests to the same host even when
// concurrencyPerHost > 1.
//
// minDelayMs/concurrencyPerHost are per-acquire() parameters, not fixed at
// construction: they come from each crawl's own (API-configurable)
// CrawlConfig, while the per-host state (last request time, in-flight
// count) is shared across every crawl the worker happens to be running, so
// two crawls hitting the same host still can't bypass each other's limits.

interface HostState {
  lastRequestAt: number;
  activeCount: number;
  queue: Array<() => void>;
}

export class HostRateLimiter {
  private readonly hosts = new Map<string, HostState>();
  private readonly crawlDelayMsByHost = new Map<string, number>();

  /** robots.txt Crawl-delay, if stricter than the caller's floor, wins. */
  setCrawlDelay(host: string, ms: number): void {
    this.crawlDelayMsByHost.set(host, ms);
  }

  private effectiveDelay(host: string, minDelayMs: number): number {
    return Math.max(minDelayMs, this.crawlDelayMsByHost.get(host) ?? 0);
  }

  /** Resolves once it's this caller's turn; call the returned function when
   * the request finishes to free the concurrency slot for the next one. */
  async acquire(host: string, minDelayMs: number, concurrencyPerHost: number): Promise<() => void> {
    let state = this.hosts.get(host);
    if (!state) {
      state = { lastRequestAt: 0, activeCount: 0, queue: [] };
      this.hosts.set(host, state);
    }
    const hostState = state;

    await new Promise<void>((resolve) => {
      const tryStart = () => {
        if (hostState.activeCount >= concurrencyPerHost) {
          hostState.queue.push(tryStart);
          return;
        }
        // Reserve the slot and the rate-limit turn synchronously, in the
        // same tick as the check above. If both happened after the wait
        // (inside the setTimeout), multiple synchronous acquire() calls
        // would all read the pre-increment state and all get admitted.
        hostState.activeCount += 1;
        const wait = Math.max(
          0,
          hostState.lastRequestAt + this.effectiveDelay(host, minDelayMs) - Date.now()
        );
        hostState.lastRequestAt = Date.now() + wait;
        setTimeout(resolve, wait);
      };
      tryStart();
    });

    return () => {
      hostState.activeCount -= 1;
      const next = hostState.queue.shift();
      if (next) next();
    };
  }
}
