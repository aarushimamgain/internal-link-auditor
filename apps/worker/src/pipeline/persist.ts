import { linkObservations, pageObservations, type Database } from '@internal-link-auditor/db';
import type { FetchResult } from '../http/fetchWithRedirects.js';
import type { ExtractedLink } from '../extract/links.js';
import type { ExtractedPage } from '../extract/page.js';

export interface PersistResult {
  pageObservationId: number;
}

/**
 * Inserts one page_observations row and its link_observations rows. Always
 * an INSERT, never an upsert — raw observations are append-only, per
 * CLAUDE.md. hrefRaw is stored exactly as extracted; resolvedUrl falls back
 * to hrefRaw verbatim only in the rare case resolution genuinely failed
 * (the column is NOT NULL), never to an invented or normalised value.
 */
export async function persistPage(
  db: Database,
  crawlId: number,
  requestedUrl: string,
  fetchResult: FetchResult,
  pageExtract: ExtractedPage,
  links: ExtractedLink[]
): Promise<PersistResult> {
  const [page] = await db
    .insert(pageObservations)
    .values({
      crawlId,
      urlRaw: requestedUrl,
      finalUrl: fetchResult.finalUrl,
      status: fetchResult.status,
      redirectChain: fetchResult.redirectChain,
      contentHash: pageExtract.contentHash,
      relCanonical: pageExtract.relCanonical,
      title: pageExtract.title,
      bodyText: pageExtract.bodyText,
      wordCount: pageExtract.wordCount,
      templateSignature: pageExtract.templateSignature,
    })
    .returning();
  if (!page) throw new Error('Insert into page_observations returned no row.');

  if (links.length > 0) {
    await db.insert(linkObservations).values(
      links.map((link) => ({
        crawlId,
        sourcePageId: page.id,
        hrefRaw: link.hrefRaw,
        resolvedUrl: link.resolvedUrl ?? link.hrefRaw,
        anchorText: link.anchorText || null,
        relAttrs: link.relAttrs,
        domContext: link.domContext,
        positionIndex: link.positionIndex,
      }))
    );
  }

  return { pageObservationId: page.id };
}
