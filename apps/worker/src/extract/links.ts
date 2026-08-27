// CRITICAL (see CLAUDE.md): href_raw is persisted exactly as authored.
// Resolving to an absolute URL here is for frontier/graph purposes only —
// it is ordinary URL resolution (RFC 3986 §5), not a canonicalisation
// policy. No P0-P5 policy is ever called in this file.

import type { CheerioAPI } from 'cheerio';

export type DomContext = 'nav' | 'header' | 'footer' | 'main' | 'aside' | 'unknown';

export interface ExtractedLink {
  hrefRaw: string;
  /** Absolute resolution of hrefRaw against pageUrl, or null if it can't be
   * resolved at all (vanishingly rare — even mailto:/javascript: hrefs
   * resolve fine, since they're already absolute in their own scheme). */
  resolvedUrl: string | null;
  anchorText: string;
  relAttrs: string[] | null;
  domContext: DomContext;
  positionIndex: number;
}

function isSemanticTag(tag: string): tag is Exclude<DomContext, 'unknown'> {
  return tag === 'nav' || tag === 'header' || tag === 'footer' || tag === 'main' || tag === 'aside';
}

function tryResolve(hrefRaw: string, pageUrl: string): string | null {
  try {
    return new URL(hrefRaw, pageUrl).href;
  } catch {
    return null;
  }
}

/** Extracts every <a href> in document order, with its DOM context and
 * position index preserved. */
export function extractLinks($: CheerioAPI, pageUrl: string): ExtractedLink[] {
  const links: ExtractedLink[] = [];
  let index = 0;

  $('a').each((_, el) => {
    const $el = $(el);
    const hrefRaw = $el.attr('href');
    if (hrefRaw === undefined) return; // <a> with no href isn't a link

    const anchorText = $el.text().replace(/\s+/g, ' ').trim();
    const relAttr = $el.attr('rel');
    const relAttrs = relAttr ? relAttr.split(/\s+/).filter(Boolean) : null;

    // Walk up to the nearest semantic ancestor. Kept inline (rather than as
    // a standalone helper) so `ancestor`'s type is inferred from $el.parent()
    // instead of needing an explicit Cheerio<AnyNode>-constrained generic.
    let domContext: DomContext = 'unknown';
    let ancestor = $el.parent();
    while (ancestor.length > 0) {
      const tag = ancestor.prop('tagName');
      const lower = tag ? tag.toLowerCase() : '';
      if (isSemanticTag(lower)) {
        domContext = lower;
        break;
      }
      ancestor = ancestor.parent();
    }

    links.push({
      hrefRaw,
      resolvedUrl: tryResolve(hrefRaw, pageUrl),
      anchorText,
      relAttrs,
      domContext,
      positionIndex: index,
    });
    index += 1;
  });

  return links;
}
