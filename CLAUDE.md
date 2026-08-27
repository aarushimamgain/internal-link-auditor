# Internal Link Auditor

Final-year B.Tech research project. A crawler + graph-analytics system that takes
a website URL, crawls it, builds the internal link graph, and outputs a short
PRIORITISED FIX LIST covering orphan pages, over-deep pages, and authority-starved
pages.

## The one architectural rule that must never be broken

Store raw link OBSERVATIONS. Derive graphs on demand.

The crawler NEVER normalises a URL before persisting it. It stores the raw href,
the resolved absolute URL, and the response chain. Canonicalisation happens later,
as a pure function over stored rows, so the same crawl can be re-analysed under
six different policies WITHOUT re-crawling.

If you ever find yourself calling a normalise function inside crawler code, stop.
That is the bug this whole project exists to study.

## Why this project exists (do not lose this framing)

This is a MATURE commercial category. Screaming Frog, Sitebulb, Ahrefs, Semrush,
OnCrawl, Lumar, Botify, Link Whisper, LinkBoss and InLinks already compute internal
PageRank, click depth and orphan pages. We are NOT building a better crawler.

We are building a measurement instrument for four things none of them do:

G1. ORPHAN DETECTION IS UNFALSIFIABLE. A link-only crawl cannot discover a page
nothing links to. We reframe it as multi-channel set reconciliation across six
independent discovery channels and measure each channel's marginal yield.

G2. TOOLS EMIT SORTABLE COLUMNS, NOT RANKED FIXES. We propose a specific
donor->target edge, simulate adding it, recompute PageRank, and rank by
gain-per-effort.

G3. CANONICALISATION IS A HIDDEN PARAMETER. We make it a first-class swappable
versioned variable and report how far the diagnosis moves across policies.

G4. NO CROSS-SITE STUDY EXISTS. We characterise 25-30 real sites across three
architecture classes.

## The unifying idea

Priority(t) = (dPR(t) / PR_mean) * Importance(t) * Confidence(t) / Effort(t)

Confidence(t) = fraction of the 6 canonicalisation policies under which page t is
flagged at all. Flagged 6/6 = real finding. Flagged 1/6 = normalisation artefact.
This is what makes the canonicalisation study load-bearing rather than a side quest.

## Canonicalisation policies (ordered, cumulative)

P0 RFC-3986 minimal scheme/host lowercase, default port strip, percent-encoding
normalise, dot-segment resolution
P1 P0 + trailing slash
P2 P1 + index files strip index.html, index.php, default.aspx
P3 P2 + tracking strip utm_*, fbclid, gclid, ref, source
P4 P3 + query normal sort remaining params, drop empty-valued params
P5 P4 + declared honour rel=canonical, follow 301 chains to terminal URL

Each is a pure function: (rawUrl, pageContext) => canonicalUrl. Versioned, named,
independently testable. Never mutate a policy in place; add a new one.

## Discovery channels

1 link graph 2 XML sitemap (recurse indexes) 3 robots.txt Sitemap: directives
4 HTML sitemap (heuristic) 5 RSS/Atom 6 llms.txt

Orphan = URL in (union of non-link channels) minus (link-graph reachable set).

## Crawl ethics — non-negotiable, this is in my report

- Obey robots.txt including crawl-delay
- Minimum 500ms between requests to the same host
- User-Agent: InternalLinkAuditor/0.1 (+https://github.com/aarushimamgain/internal-link-auditor)
- Hard cap 500 pages per site by default
- Never crawl anything behind auth, never submit forms
- Publish full crawl config with every experiment run

## Stack (fixed, do not substitute)

Node 20 + TypeScript strict, Express, cheerio, BullMQ + Redis, PostgreSQL +
Drizzle, graphology (+ graphology-metrics), React + Vite + Cytoscape.js, vitest.

No GNNs. No embeddings. Topical similarity uses TF-IDF cosine only — scope control.

## Working agreements

- Small commits, conventional commit messages
- Every non-obvious choice gets a dated entry in docs/DECISIONS.md
- Every bug that cost >20min gets an entry in docs/ERRORS.md
- Pure functions in packages/core must have unit tests before I move on
- Ask me before adding a dependency
- Never fabricate results. Experiment scripts read real crawl data or fail loudly.
