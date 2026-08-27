// A pragmatic subset of RFC 9309: User-agent groups, Disallow/Allow with `*`
// wildcards and `$` end-anchors (longest match wins, ties go to Allow),
// Crawl-delay, and Sitemap directives. Does not implement %-encoding
// normalisation of paths before matching — real-world robots.txt files
// essentially never rely on it, and this project studies URL normalisation
// policy at the canonicalisation layer, not here.

import { fetchWithTimeout } from './fetchWithTimeout.js';

export interface RobotsRule {
  allow: boolean;
  pattern: string;
}

export interface RobotsPolicy {
  isAllowed(pathWithQuery: string): boolean;
  crawlDelaySeconds: number | undefined;
  sitemaps: string[];
}

const ALLOW_ALL: RobotsPolicy = {
  isAllowed: () => true,
  crawlDelaySeconds: undefined,
  sitemaps: [],
};

/** Fetches and parses robots.txt for an origin. Unreachable or non-2xx
 * robots.txt is treated as "no restrictions", per convention. */
export async function fetchRobotsPolicy(
  origin: string,
  userAgent: string,
  timeoutMs: number
): Promise<RobotsPolicy> {
  let text: string;
  try {
    const res = await fetchWithTimeout(new URL('/robots.txt', origin).href, {
      userAgent,
      timeoutMs,
    });
    if (!res.ok) return ALLOW_ALL;
    text = await res.text();
  } catch {
    return ALLOW_ALL;
  }
  return parseRobotsTxt(text, userAgent);
}

interface Group {
  agents: string[];
  rules: RobotsRule[];
  crawlDelaySeconds?: number;
}

export function parseRobotsTxt(text: string, userAgent: string): RobotsPolicy {
  const groups: Group[] = [];
  const sitemaps: string[] = [];
  let current: Group | null = null;
  let sawRuleSinceAgent = false;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;
    const sepIdx = line.indexOf(':');
    if (sepIdx === -1) continue;
    const field = line.slice(0, sepIdx).trim().toLowerCase();
    const value = line.slice(sepIdx + 1).trim();

    if (field === 'sitemap') {
      if (value) sitemaps.push(value);
      continue;
    }
    if (field === 'user-agent') {
      if (current && sawRuleSinceAgent) current = null;
      if (!current) {
        current = { agents: [] as string[], rules: [] as RobotsRule[] };
        groups.push(current);
        sawRuleSinceAgent = false;
      }
      current.agents.push(value.toLowerCase());
      continue;
    }
    if (!current) continue; // a rule before any User-agent line is meaningless
    sawRuleSinceAgent = true;

    if (field === 'disallow') {
      if (value !== '') current.rules.push({ allow: false, pattern: value });
      continue;
    }
    if (field === 'allow') {
      if (value !== '') current.rules.push({ allow: true, pattern: value });
      continue;
    }
    if (field === 'crawl-delay') {
      const seconds = Number.parseFloat(value);
      if (!Number.isNaN(seconds)) current.crawlDelaySeconds = seconds;
      continue;
    }
  }

  // RFC 9309: if multiple groups target the same product token, their rules
  // are combined, not just the first one used.
  const productToken = extractProductToken(userAgent);
  const specific = groups.filter((g) => g.agents.includes(productToken));
  const matching = specific.length > 0 ? specific : groups.filter((g) => g.agents.includes('*'));

  if (matching.length === 0) {
    return { isAllowed: () => true, crawlDelaySeconds: undefined, sitemaps };
  }

  const rules = matching.flatMap((g) => g.rules);
  const crawlDelaySeconds = matching.map((g) => g.crawlDelaySeconds).find((d) => d !== undefined);

  return {
    isAllowed: (path) => evaluate(rules, path),
    crawlDelaySeconds,
    sitemaps,
  };
}

function extractProductToken(userAgent: string): string {
  const token = userAgent.split('/')[0]?.trim();
  return (token || userAgent).toLowerCase();
}

function patternToRegExp(pattern: string): RegExp {
  const anchored = pattern.endsWith('$');
  const body = anchored ? pattern.slice(0, -1) : pattern;
  const escaped = body
    .split('*')
    .map((segment) => segment.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp('^' + escaped + (anchored ? '$' : ''));
}

function evaluate(rules: RobotsRule[], path: string): boolean {
  let best: RobotsRule | null = null;
  for (const rule of rules) {
    if (!patternToRegExp(rule.pattern).test(path)) continue;
    if (!best || rule.pattern.length > best.pattern.length) {
      best = rule;
    } else if (rule.pattern.length === best.pattern.length && rule.allow && !best.allow) {
      best = rule;
    }
  }
  return best ? best.allow : true;
}

/** Fetches robots.txt at most once per origin for the life of the worker
 * process; concurrent requests for the same origin share one in-flight
 * fetch rather than racing. */
export class RobotsCache {
  private readonly cache = new Map<string, Promise<RobotsPolicy>>();

  get(origin: string, userAgent: string, timeoutMs: number): Promise<RobotsPolicy> {
    let pending = this.cache.get(origin);
    if (!pending) {
      pending = fetchRobotsPolicy(origin, userAgent, timeoutMs);
      this.cache.set(origin, pending);
    }
    return pending;
  }
}
