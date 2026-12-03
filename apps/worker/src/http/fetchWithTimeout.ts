export interface TimeoutFetchOptions {
  userAgent: string;
  timeoutMs: number;
}

/** `fetch` with an AbortController-based timeout and our User-Agent set. */
export async function fetchWithTimeout(
  url: string,
  opts: TimeoutFetchOptions,
  init?: RequestInit
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
  try {
    return await fetch(url, {
      ...init,
      headers: { 'User-Agent': opts.userAgent, ...init?.headers },
      signal: controller.signal,
    });
  } catch (err) {
    // undici reports every network failure as a bare "fetch failed" and hides
    // the real reason (DNS, refused, reset, TLS...) in `cause`. Surface it.
    if (controller.signal.aborted) throw new Error(`timed out after ${opts.timeoutMs}ms`);
    const cause = (err as { cause?: { code?: string; message?: string } }).cause;
    if (cause) throw new Error(`fetch failed: ${cause.code ?? cause.message ?? 'unknown cause'}`);
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
