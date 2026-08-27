import type { CheerioAPI } from 'cheerio';
import { createHash } from 'node:crypto';

const BOILERPLATE_SELECTOR =
  'script, style, noscript, nav, header, footer, aside, form, iframe, svg';

export interface ExtractedPage {
  title: string | null;
  /** Boilerplate-stripped visible body text for later TF-IDF analysis. */
  bodyText: string;
  /** Raw, unresolved rel=canonical href as declared on the page. */
  relCanonical: string | null;
  wordCount: number;
  contentHash: string;
  templateSignature: string;
}

function sha1(input: string): string {
  return createHash('sha1').update(input).digest('hex');
}

/**
 * @param outboundLinkTargets Resolved link targets from extractLinks(), used
 *   to build the template signature (a hash of the page's sorted, deduped
 *   outbound-link set — pages sharing a template tend to share this set).
 */
export function extractPage(
  $: CheerioAPI,
  html: string,
  outboundLinkTargets: string[]
): ExtractedPage {
  const title = $('title').first().text().trim() || null;
  const relCanonical = $('link[rel="canonical"]').first().attr('href') ?? null;

  const bodyClone = $('body').clone();
  bodyClone.find(BOILERPLATE_SELECTOR).remove();
  const text = bodyClone.text().replace(/\s+/g, ' ').trim();
  const wordCount = text === '' ? 0 : text.split(' ').length;

  const uniqueSortedTargets = [...new Set(outboundLinkTargets)].sort();

  return {
    title,
    bodyText: text,
    relCanonical,
    wordCount,
    contentHash: sha1(html),
    templateSignature: sha1(uniqueSortedTargets.join('\n')),
  };
}
