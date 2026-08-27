// One-shot CLI: runs discovery channels 2-6 against a site (no page crawl,
// no BullMQ/Redis needed) and prints the row counts per channel.
//
//   tsx src/run-discovery.ts <siteUrl>

import { createDb, crawls, sites } from '@internal-link-auditor/db';
import { DEFAULT_CRAWL_CONFIG } from '@internal-link-auditor/core';
import { runDiscovery } from './discovery/run.js';

async function main() {
  const siteUrlArg = process.argv[2];
  if (!siteUrlArg) {
    console.error('Usage: tsx src/run-discovery.ts <siteUrl>');
    process.exitCode = 1;
    return;
  }

  const siteUrl = new URL(siteUrlArg);
  const origin = siteUrl.origin;
  const host = siteUrl.host;

  const db = createDb();

  const [site] = await db
    .insert(sites)
    .values({ domain: host, name: host })
    .onConflictDoUpdate({ target: sites.domain, set: { name: host } })
    .returning();
  if (!site) throw new Error('Failed to create/find site.');

  const [crawl] = await db
    .insert(crawls)
    .values({
      siteId: site.id,
      status: 'completed',
      config: { discoveryOnly: true, siteUrl: origin },
      startedAt: new Date(),
      finishedAt: new Date(),
    })
    .returning();
  if (!crawl) throw new Error('Failed to create crawl.');

  console.log(`Running discovery for ${host} (crawl ${crawl.id})...`);

  const counts = await runDiscovery(db, crawl.id, {
    siteBaseUrl: origin,
    userAgent: DEFAULT_CRAWL_CONFIG.userAgent,
    timeoutMs: DEFAULT_CRAWL_CONFIG.requestTimeoutMs,
  });

  console.log(`Discovery complete for crawl ${crawl.id}:`);
  for (const [channel, n] of Object.entries(counts)) {
    console.log(`  ${channel}: ${n}`);
  }

  await db.$client.end();
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
