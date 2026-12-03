import { useCallback, useEffect, useState } from 'react';
import './app.css';

// ---------- API shapes ----------

type CrawlStatus = 'pending' | 'running' | 'completed' | 'failed';

interface CrawlSummary {
  id: number;
  status: CrawlStatus;
  host: string;
  startedAt: string | null;
  finishedAt: string | null;
  pageObservationCount: number;
}

interface RecentPage {
  id: number;
  url: string;
  status: number | null;
  title: string | null;
  wordCount: number | null;
  fetchedAt: string;
}

interface CrawlDetail {
  crawlId: number;
  status: CrawlStatus;
  host: string | null;
  config: { maxPages: number; minDelayMs: number; seedHost: string; userAgent: string };
  startedAt: string | null;
  finishedAt: string | null;
  lastFetchedAt: string | null;
  pageObservationCount: number;
  linkObservationCount: number;
  queue: {
    waiting: number;
    active: number;
    failed: number;
    failures: { url: string; reason: string }[];
  };
  statusCodes: { status: number | null; n: number }[];
  recentPages: RecentPage[];
}

// ---------- helpers ----------

const fmt = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
const num = (n: number) => (n < 10_000 ? n.toLocaleString('en') : fmt.format(n));

function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

function ago(iso: string | null, now: number): string {
  if (!iso) return '—';
  const s = Math.round((now - new Date(iso).getTime()) / 1000);
  if (s < 5) return 'just now';
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return new Date(iso).toLocaleDateString();
}

function pathOf(url: string): string {
  try {
    const u = new URL(url);
    return u.pathname + u.search || '/';
  } catch {
    return url;
  }
}

type StatusClass = 'ok' | 'redirect' | 'client' | 'server';
const STATUS_CLASSES: { key: StatusClass; label: string; icon: string }[] = [
  { key: 'ok', label: 'OK (2xx)', icon: '✓' },
  { key: 'redirect', label: 'Redirect (3xx)', icon: '↪' },
  { key: 'client', label: 'Client error (4xx)', icon: '!' },
  { key: 'server', label: 'Server / network error', icon: '✕' },
];
function classify(status: number | null): StatusClass {
  if (status !== null && status >= 200 && status < 300) return 'ok';
  if (status !== null && status >= 300 && status < 400) return 'redirect';
  if (status !== null && status >= 400 && status < 500) return 'client';
  return 'server';
}

function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const i = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(i);
  }, [intervalMs]);
  return now;
}

function readHashCrawl(): number | undefined {
  const m = /crawl=(\d+)/.exec(window.location.hash);
  return m ? Number(m[1]) : undefined;
}

// ---------- small components ----------

const STATUS_TEXT: Record<CrawlStatus, string> = {
  pending: 'Queued',
  running: 'Crawling',
  completed: 'Completed',
  failed: 'Failed',
};

function StatusBadge({ status }: { status: CrawlStatus }) {
  return (
    <span className={`badge badge-${status}`}>
      <i aria-hidden="true" />
      {STATUS_TEXT[status]}
    </span>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="stat">
      <span className="stat-label">{label}</span>
      <span className="stat-value">{value}</span>
      {hint && <span className="stat-hint">{hint}</span>}
    </div>
  );
}

function StatusBreakdown({ codes }: { codes: CrawlDetail['statusCodes'] }) {
  const totals: Record<StatusClass, number> = { ok: 0, redirect: 0, client: 0, server: 0 };
  for (const c of codes) totals[classify(c.status)] += c.n;
  const total = Object.values(totals).reduce((a, b) => a + b, 0);
  const [hover, setHover] = useState<StatusClass>();
  if (total === 0) return <p className="muted">No pages fetched yet.</p>;
  return (
    <div className="breakdown">
      <div className="segbar" role="img" aria-label="HTTP status breakdown">
        {STATUS_CLASSES.filter((s) => totals[s.key] > 0).map((s) => {
          const pct = (totals[s.key] / total) * 100;
          return (
            <div
              key={s.key}
              className={`seg seg-${s.key}`}
              style={{ flexGrow: totals[s.key] }}
              onMouseEnter={() => setHover(s.key)}
              onMouseLeave={() => setHover(undefined)}
            >
              {pct >= 12 && <span>{Math.round(pct)}%</span>}
              {hover === s.key && (
                <div className="tip">
                  {s.label}: <b>{num(totals[s.key])}</b> pages ({pct.toFixed(1)}%)
                </div>
              )}
            </div>
          );
        })}
      </div>
      <ul className="legend">
        {STATUS_CLASSES.map((s) => (
          <li key={s.key} className={totals[s.key] === 0 ? 'zero' : ''}>
            <span className={`dot dot-${s.key}`} aria-hidden="true">
              {s.icon}
            </span>
            {s.label}
            <b>{num(totals[s.key])}</b>
          </li>
        ))}
      </ul>
      {codes.some((c) => classify(c.status) !== 'ok') && (
        <p className="codes">
          {codes.map((c) => (
            <span key={String(c.status)}>
              {c.status === null || c.status === 0 ? 'no response' : c.status} × {c.n}
            </span>
          ))}
        </p>
      )}
    </div>
  );
}

// ---------- crawl dashboard ----------

function CrawlView({ detail, now }: { detail: CrawlDetail; now: number }) {
  const started = detail.startedAt ? new Date(detail.startedAt).getTime() : now;
  const end =
    detail.status === 'running'
      ? now
      : new Date(detail.finishedAt ?? detail.lastFetchedAt ?? now).getTime();
  const elapsedMs = end - started;
  const pages = detail.pageObservationCount;
  const rate = elapsedMs > 5000 ? (pages / elapsedMs) * 60_000 : 0;
  const max = detail.config.maxPages;
  const running = detail.status === 'running' || detail.status === 'pending';
  const pct = Math.min(100, (pages / max) * 100);
  const q = detail.queue;

  let headline: string;
  if (running && q.active + q.waiting === 0 && pages === 0) headline = 'Starting up…';
  else if (running)
    headline = `Fetching pages — ${q.active} in flight, ${q.waiting} waiting in the queue.`;
  else if (detail.status === 'completed')
    headline =
      pages >= max
        ? `Stopped at the ${num(max)}-page limit.`
        : `Finished: the queue is empty, no more pages to fetch.`;
  else headline = 'The crawl ended without fetching any pages. See the failed jobs below.';

  return (
    <div className="crawl">
      <div className="crawl-head">
        <div>
          <p className="eyebrow">Crawl #{detail.crawlId}</p>
          <h2>{detail.host}</h2>
          <p className="headline">{headline}</p>
        </div>
        <StatusBadge status={detail.status} />
      </div>

      <div className="progress-wrap">
        <div className="progress-text">
          <span>
            <b>{num(pages)}</b> of up to {num(max)} pages
          </span>
          <span className="muted">
            {running
              ? 'page limit — the crawl may finish sooner'
              : `${Math.round(pct)}% of limit used`}
          </span>
        </div>
        <div className={`progress ${running ? 'live' : ''}`}>
          <div style={{ width: `${Math.max(pct, pages > 0 ? 1 : 0)}%` }} />
        </div>
      </div>

      <div className="stats">
        <Stat label="Pages fetched" value={num(pages)} />
        <Stat
          label="Links recorded"
          value={num(detail.linkObservationCount)}
          hint="raw observations"
        />
        <Stat label="In queue" value={num(q.waiting + q.active)} hint={`${q.active} active`} />
        <Stat label="Failed jobs" value={num(q.failed)} />
        <Stat label="Speed" value={rate ? `${rate.toFixed(0)}/min` : '—'} hint="pages per minute" />
        <Stat
          label={running ? 'Running for' : 'Took'}
          value={duration(elapsedMs)}
          hint={`started ${ago(detail.startedAt, now)}`}
        />
      </div>

      <div className="grid2">
        <section className="card">
          <h3>Response status</h3>
          <StatusBreakdown codes={detail.statusCodes} />
        </section>
        <section className="card">
          <h3>Crawl settings</h3>
          <dl className="settings">
            <dt>Politeness delay</dt>
            <dd>{detail.config.minDelayMs} ms between requests</dd>
            <dt>Page limit</dt>
            <dd>{num(max)}</dd>
            <dt>robots.txt</dt>
            <dd>respected</dd>
            <dt>User-Agent</dt>
            <dd className="mono small">{detail.config.userAgent}</dd>
          </dl>
        </section>
      </div>

      {q.failures.length > 0 && (
        <section className="card">
          <h3>Failed jobs</h3>
          <ul className="failures">
            {q.failures.map((f) => (
              <li key={f.url}>
                <span className="mono">{pathOf(f.url)}</span>
                <span className="muted">{f.reason}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="card">
        <div className="card-head">
          <h3>Latest pages</h3>
          {running && (
            <span className="live-dot">
              <i aria-hidden="true" /> live
            </span>
          )}
        </div>
        {detail.recentPages.length === 0 ? (
          <p className="muted">Waiting for the first page…</p>
        ) : (
          <table className="pages">
            <thead>
              <tr>
                <th>Status</th>
                <th>Page</th>
                <th className="num">Words</th>
                <th className="num">Fetched</th>
              </tr>
            </thead>
            <tbody>
              {detail.recentPages.map((p) => {
                const c = classify(p.status);
                return (
                  <tr key={p.id}>
                    <td>
                      <span className={`code code-${c}`}>{p.status || 'ERR'}</span>
                    </td>
                    <td className="page-td">
                      <div className="page-cell">
                        <span className="title">{p.title || <em>untitled</em>}</span>
                        <a className="mono url" href={p.url} target="_blank" rel="noreferrer">
                          {pathOf(p.url)}
                        </a>
                      </div>
                    </td>
                    <td className="num">{p.wordCount != null ? num(p.wordCount) : '—'}</td>
                    <td className="num muted">{ago(p.fetchedAt, now)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}

// ---------- ranked fixes (real analysis) ----------

type FlagReason = 'unreachable' | 'over-deep' | 'authority-starved';

interface Fix {
  donor: string;
  target: string;
  deltaPr: number;
  relativeGain: number;
  targetPagerank: number;
  confidence: number;
  effort: string;
  priority: number;
  policies: string[];
  reasons: FlagReason[];
}

interface PolicySummary {
  policyId: string;
  pages: number;
  maxDepth: number;
  flagged: number;
  unreachable: number;
  overDeep: number;
  starved: number;
  fixes: number;
}

interface FixesResponse {
  state: 'none' | 'running' | 'failed' | 'done';
  error?: string;
  progress?: number;
  ranAt: string | null;
  textCoverage: number;
  policies: PolicySummary[];
  fixes: Fix[];
}

const REASON_TEXT: Record<FlagReason, string> = {
  unreachable: 'Unreachable from homepage',
  'over-deep': 'More than 3 clicks deep',
  'authority-starved': 'Low PageRank (bottom 25%)',
};

function FixesPanel({ crawl, now }: { crawl: CrawlDetail; now: number }) {
  const [data, setData] = useState<FixesResponse>();
  const [error, setError] = useState<string>();
  const [starting, setStarting] = useState(false);
  const finished = crawl.status === 'completed' || crawl.status === 'failed';

  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        const r = await fetch(`/crawls/${crawl.crawlId}/fixes`);
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const d: FixesResponse = await r.json();
        if (stop) return;
        setData(d);
        if (d.state === 'running') timer = setTimeout(tick, 2000);
      } catch (e) {
        if (!stop) setError(`Could not load analysis: ${e instanceof Error ? e.message : e}`);
      }
    };
    setData(undefined);
    setError(undefined);
    void tick();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [crawl.crawlId, starting]);

  async function analyse() {
    setError(undefined);
    setStarting(true);
    try {
      const r = await fetch(`/crawls/${crawl.crawlId}/analyse`, { method: 'POST' });
      const body = await r.json().catch(() => null);
      if (!r.ok) setError(body?.error ?? `HTTP ${r.status}`);
    } finally {
      setStarting(false);
    }
  }

  const running = data?.state === 'running';
  const hasResults = data && data.policies.length > 0;

  return (
    <section className="card fixes-card">
      <div className="card-head">
        <div>
          <h3>Ranked fixes</h3>
          <p className="muted sub">
            Links to add, ranked by expected PageRank gain × how many of the 6 canonicalisation
            policies agree the target needs help.
          </p>
        </div>
        {finished && (
          <button className="primary" onClick={analyse} disabled={running || starting}>
            {running ? 'Analysing…' : hasResults ? 'Re-run analysis' : 'Analyse crawl'}
          </button>
        )}
      </div>

      {error && <p className="error">{error}</p>}
      {!finished && <p className="muted">Available once the crawl finishes.</p>}
      {finished && data?.state === 'none' && (
        <p className="muted">
          Not analysed yet. Analysis builds the link graph under all 6 policies, flags weak pages,
          and simulates candidate links. It usually takes a few seconds to a minute.
        </p>
      )}
      {running && (
        <div className="progress-wrap">
          <div className="progress-text">
            <span>Building graphs and simulating links…</span>
            <span className="muted">{Math.round(Number(data?.progress ?? 0))}%</span>
          </div>
          <div className="progress live">
            <div style={{ width: `${Math.max(5, Number(data?.progress ?? 0))}%` }} />
          </div>
        </div>
      )}
      {data?.state === 'failed' && <p className="error">Analysis failed: {data.error}</p>}
      {finished && data && data.textCoverage < 1 && (
        <p className="warn">
          Only {Math.round(data.textCoverage * 100)}% of this crawl's pages have stored text, so
          topical matching can't pick donor pages
          {data.textCoverage === 0 ? ' and no fixes can be proposed' : ' for the rest'}. Re-crawl
          the site to fix this. Crawls before Dec 3 were recorded without page text.
        </p>
      )}

      {hasResults && (
        <>
          <h4>Policy sensitivity</h4>
          <p className="muted sub">
            The same crawl under each URL-normalisation policy. Where the rows differ, the diagnosis
            depends on how URLs are canonicalised.
          </p>
          <table className="pages policy-table">
            <thead>
              <tr>
                <th>Policy</th>
                <th className="num">Pages</th>
                <th className="num">Max depth</th>
                <th className="num">Flagged</th>
                <th className="num">Unreachable</th>
                <th className="num">Too deep</th>
                <th className="num">Low PageRank</th>
                <th className="num">Fixes</th>
              </tr>
            </thead>
            <tbody>
              {data.policies.map((p) => (
                <tr key={p.policyId}>
                  <td>
                    <b>{p.policyId}</b>
                  </td>
                  <td className="num">{num(p.pages)}</td>
                  <td className="num">{p.maxDepth}</td>
                  <td className="num">{num(p.flagged)}</td>
                  <td className="num">{num(p.unreachable)}</td>
                  <td className="num">{num(p.overDeep)}</td>
                  <td className="num">{num(p.starved)}</td>
                  <td className="num">{num(p.fixes)}</td>
                </tr>
              ))}
            </tbody>
          </table>

          <h4>
            Top {data.fixes.length} fixes
            {data.ranAt && <span className="muted"> · analysed {ago(data.ranAt, now)}</span>}
          </h4>
          {data.fixes.length === 0 ? (
            <p className="muted">
              No fixes proposed: no eligible donor page is topically similar enough to any flagged
              page.
            </p>
          ) : (
            <ol className="fix-list">
              {data.fixes.map((f, i) => (
                <li key={`${f.donor}>${f.target}`}>
                  <span className="rank">{String(i + 1).padStart(2, '0')}</span>
                  <div className="fix-body">
                    <div className="fix-line">
                      Add a link from{' '}
                      <a className="mono" href={f.donor} target="_blank" rel="noreferrer">
                        {pathOf(f.donor)}
                      </a>{' '}
                      to{' '}
                      <a className="mono" href={f.target} target="_blank" rel="noreferrer">
                        {pathOf(f.target)}
                      </a>
                    </div>
                    <div className="chips">
                      {f.reasons.map((r) => (
                        <span key={r} className={`chip chip-${r}`}>
                          {REASON_TEXT[r]}
                        </span>
                      ))}
                    </div>
                  </div>
                  <div className="fix-metrics">
                    <span title="Simulated PageRank gain for the target, relative to its current PageRank">
                      <b>+{(f.relativeGain * 100).toFixed(0)}%</b> PageRank
                    </span>
                    <span title="Share of the 6 policies under which the target is flagged">
                      {Math.round(f.confidence * 6)}/6 policies agree
                    </span>
                    <span className="muted">effort {f.effort}</span>
                  </div>
                </li>
              ))}
            </ol>
          )}
        </>
      )}
    </section>
  );
}

// ---------- app ----------

export default function App() {
  const [url, setUrl] = useState('https://books.toscrape.com/');
  const [maxPages, setMaxPages] = useState(500);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [crawls, setCrawls] = useState<CrawlSummary[]>([]);
  const [selected, setSelected] = useState<number | undefined>(readHashCrawl);
  const [detail, setDetail] = useState<CrawlDetail>();
  const [loadError, setLoadError] = useState<string>();
  const now = useNow();

  const loadCrawls = useCallback(async () => {
    try {
      const r = await fetch('/crawls');
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const list: CrawlSummary[] = await r.json();
      setCrawls(list);
      setLoadError(undefined);
      setSelected((cur) => cur ?? list[0]?.id);
    } catch {
      setLoadError('Cannot reach the API on :3000. Is `pnpm dev` running?');
    }
  }, []);

  useEffect(() => {
    void loadCrawls();
    const i = setInterval(loadCrawls, 5000);
    return () => clearInterval(i);
  }, [loadCrawls]);

  useEffect(() => {
    if (selected === undefined) return;
    window.history.replaceState(null, '', `#crawl=${selected}`);
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        const r = await fetch(`/crawls/${selected}`);
        if (r.ok) {
          const d: CrawlDetail = await r.json();
          if (stop) return;
          setDetail(d);
          if (d.status === 'running' || d.status === 'pending') timer = setTimeout(tick, 1500);
          else void loadCrawls();
        }
      } catch {
        if (!stop) timer = setTimeout(tick, 4000);
      }
    };
    setDetail((d) => (d?.crawlId === selected ? d : undefined));
    void tick();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [selected, loadCrawls]);

  async function launch(e: React.FormEvent) {
    e.preventDefault();
    setError(undefined);
    setBusy(true);
    try {
      const r = await fetch('/crawls', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ seedUrl: url.trim(), maxPages }),
      });
      const body = await r.json().catch(() => null);
      if (!r.ok) {
        setError(body?.error ?? `Request failed (HTTP ${r.status}). Is the API running on :3000?`);
        return;
      }
      setSelected(body.crawlId);
      void loadCrawls();
    } catch (err) {
      setError(`Could not reach the API: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="app">
      <header className="top">
        <div className="brand">
          <span className="logo" aria-hidden="true">
            ⌁
          </span>
          <div>
            <h1>Internal Link Auditor</h1>
            <p>Crawl a site, record every internal link, find orphan and buried pages.</p>
          </div>
        </div>
      </header>

      <form className="launch card" onSubmit={launch}>
        <label className="grow">
          <span>Seed URL</span>
          <input
            type="url"
            required
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://example.com/"
          />
        </label>
        <label>
          <span>Page limit</span>
          <input
            type="number"
            min={1}
            max={5000}
            value={maxPages}
            onChange={(e) => setMaxPages(Number(e.target.value))}
          />
        </label>
        <button className="primary" disabled={busy}>
          {busy ? 'Starting…' : 'Start crawl'}
        </button>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </form>

      <div className="layout">
        <aside className="card history">
          <h3>Crawls</h3>
          {loadError && <p className="error">{loadError}</p>}
          {crawls.length === 0 && !loadError && <p className="muted">No crawls yet.</p>}
          <ul>
            {crawls.map((c) => (
              <li key={c.id}>
                <button
                  className={c.id === selected ? 'selected' : ''}
                  onClick={() => setSelected(c.id)}
                >
                  <span className="h-host">{c.host}</span>
                  <span className="h-meta">
                    <StatusBadge status={c.status} />
                    <span>{num(c.pageObservationCount)} pages</span>
                  </span>
                  <span className="h-time">
                    #{c.id} · {ago(c.startedAt, now)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </aside>

        <main>
          {detail ? (
            <CrawlView detail={detail} now={now} />
          ) : (
            <div className="card empty">
              {selected === undefined
                ? 'Start a crawl above to see its progress here.'
                : 'Loading crawl…'}
            </div>
          )}
          {detail && <FixesPanel crawl={detail} now={now} />}
        </main>
      </div>
    </div>
  );
}
