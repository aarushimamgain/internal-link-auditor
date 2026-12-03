// A pure, dependency-free (no node:crypto — this package is also imported by
// apps/web) hash, used only to keep BullMQ job IDs short and deterministic.
// Not cryptographic; collision resistance just needs to be "good enough for
// a few hundred URLs per crawl", not adversarial.
function djb2(input: string): string {
  let hash = 5381;
  for (let i = 0; i < input.length; i++) {
    hash = ((hash << 5) + hash + input.charCodeAt(i)) | 0;
  }
  return (hash >>> 0).toString(16);
}

/**
 * Deterministic BullMQ job ID for a (crawlId, url) pair. Adding a job with
 * the same ID twice is a no-op in BullMQ, which is what makes a crawl safe
 * to resume: re-enqueueing the same frontier never creates duplicate jobs.
 */
export function crawlJobId(crawlId: number, url: string): string {
  // "-" not ":": BullMQ rejects custom job IDs containing ":" (its Redis key separator).
  return `${crawlId}-${djb2(url)}`;
}
