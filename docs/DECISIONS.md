# Decisions

Dated log of non-obvious architectural and methodological choices, per the
working agreements in CLAUDE.md.

## Format

    ## YYYY-MM-DD — Title

    **Decision:** ...
    **Why:** ...
    **Alternatives considered:** ...

## 2026-08-27 â€” Harmonic centrality for disconnected crawl graphs

**Decision:** Use harmonic centrality alongside PageRank, rather than closeness
centrality, for the derived internal-link graph.
**Why:** A crawl graph legitimately contains pages unreachable from the homepage
(including candidates found by non-link discovery channels). Harmonic centrality
assigns those nodes a defined score instead of requiring an arbitrary
disconnected-graph convention; see Boldi & Vigna, _Axioms for Centrality_
(2014).
**Alternatives considered:** Closeness centrality (rejected: its treatment of
unreachable nodes is convention-dependent and would weaken the orphan analysis).

## 2026-08-21 — packages/core gains a crawl/ module

**Decision:** Added `packages/core/src/crawl/` (queue name, `CrawlConfig`,
`CrawlJobData`, `crawlJobId`) — outside the "canonicalisation, graph, scoring"
scope CLAUDE.md originally named for this package.
**Why:** apps/api enqueues crawl jobs, apps/worker processes them; the queue
name and job shape are a contract both sides must agree on byte-for-byte. Two
apps don't depend on each other in this layout, so the only alternative to a
shared package was duplicating that contract as parallel string literals in
both apps — a silent-drift risk (a typo'd queue name in one app fails with no
compiler error). `crawlJobId` uses a small dependency-free hash instead of
`node:crypto`, specifically so this module stays safe to import from
apps/web's browser bundle too.
**Alternatives considered:** Duplicate the contract in both apps (rejected:
correctness risk); a new `packages/queue` (rejected: more ceremony than one
small file justifies at this size).

## 2026-08-21 — Frontier restricted to the seed's own host

**Decision:** `enqueueDiscoveredLinks` only enqueues a fetch job for a
discovered link when its host exactly matches the crawl's seed host.
**Why:** This is an _internal_ link auditor — CLAUDE.md frames the whole
project around one site's internal link graph. Without this filter, a single
outbound link to a large external site would let the crawl wander off-domain
and burn the 500-page budget on someone else's pages.
**Alternatives considered:** Configurable allow-list of hosts (deferred —
no current need; add if a real site under study spans multiple hosts, e.g.
a bare domain plus a docs subdomain that should count as "internal").

## 2026-08-21 — Redirects followed manually, not via fetch's default behaviour

**Decision:** `fetchWithRedirects` calls `fetch(url, { redirect: 'manual' })`
and follows Location headers itself, building the hop-by-hop chain.
**Why:** Node's fetch follows redirects transparently by default and only
exposes the final URL — the intermediate hops (and their individual status
codes) are unrecoverable. CLAUDE.md requires the full chain persisted in
`page_observations.redirect_chain`.
**Alternatives considered:** None viable — this is the only way to observe
the chain with the platform fetch API.

## 2026-08-21 — Resume reconciles against Postgres, not the BullMQ queue

**Decision:** `resumeCrawl` recomputes the frontier as (link targets seen in
`link_observations` for this crawl) minus (URLs already in
`page_observations` for this crawl) — it never inspects what's left in the
Redis queue.
**Why:** Matches the project's own "raw observations are durable, Redis is
disposable" philosophy. A crawl surviving a Redis flush/restart is the actual
resumability guarantee that matters; BullMQ's jobId dedup (`crawlJobId`) is
still used during a _live_ crawl for efficiency, but isn't trusted as the
resume mechanism.
**Alternatives considered:** Trust BullMQ's completed-job history (rejected:
not durable — completed jobs can be cleaned up, and a jobId then becomes
reusable, silently defeating dedup).

## 2026-08-21 — robots.txt: merge all matching User-agent groups

**Decision:** When multiple `User-agent:` groups match our product token (or
`*`), their Disallow/Allow/Crawl-delay rules are combined, not just the
first group used.
**Why:** Caught by a test while writing the parser — robots.txt commonly
restarts a group (a fresh `User-agent: *` block) after one set of rules,
and RFC 9309 specifies combining rules for repeated matching groups rather
than picking one arbitrarily.
**Alternatives considered:** First-match-wins (rejected: silently drops
real Disallow rules whenever a site's robots.txt has more than one block
for the same agent, which is common).

## 2026-12-03 — Fix targets: depth > 3, bottom PageRank quartile, or unreachable

**Decision:** A page is flagged as a fix target under a policy if it is
unreachable from the homepage in the link graph, more than 3 clicks deep
(over-deep), or at/below the 25th-percentile PageRank (authority-starved).
The homepage is never flagged. Ties at the PageRank cut-off are all flagged.
**Why:** Depth > 3 matches the common three-click guideline used by
commercial tools, keeping results comparable. The bottom quartile mirrors
the prioritiser's existing top-quartile donor rule.
**Alternatives considered:** depth > 4; deepest 10% (site-relative, harder to
compare across sites); <= 1 unique inlink; < 50% of mean PageRank.

## 2026-12-03 — Analysis runs on demand in the worker; fixes merged on P5 URLs

**Decision:** Analysis (canonicalise -> graph -> flag -> prioritise, all six
policies) is started by a button in the UI and runs as a BullMQ `analysis`
job in the worker, not in the API process. When presenting one fix list,
recommendations from the six policies are merged per donor -> target after
mapping each policy's canonical URLs to their P5 form via the stored
canonical maps; the highest-priority scoring is kept.
**Why:** PageRank simulations are CPU-bound and would block the API's event
loop. Without the P5 merge the same fix appears twice (e.g. `/x/index.html`
under P0/P1 and `/x/` under P2+), which is the canonicalisation effect
itself, but noise in a fix list.
**Alternatives considered:** Automatic analysis on crawl completion (harder
to re-run after scoring changes); merging on raw canonical strings.
