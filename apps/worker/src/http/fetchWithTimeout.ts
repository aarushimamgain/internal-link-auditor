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
  } finally {
    clearTimeout(timer);
  }
}
