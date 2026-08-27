import { describe, expect, it } from 'vitest';
import { P0, P1, P2, P3, P4, P5, POLICIES } from './policies.js';

describe('policy registry', () => {
  it('exposes exactly P0-P5 in order', () => {
    expect(POLICIES.map((p) => p.id)).toEqual(['P0', 'P1', 'P2', 'P3', 'P4', 'P5']);
  });

  it('every policy carries a version string', () => {
    for (const policy of POLICIES) {
      expect(typeof policy.version).toBe('string');
      expect(policy.version.length).toBeGreaterThan(0);
    }
  });
});

// Non-canonicalisable input: no policy should ever throw, and none of them
// can meaningfully transform these, so all must pass them through unchanged.
describe('defensive pass-through (all policies)', () => {
  const nonCanonicalisable = [
    ['mailto link', 'mailto:person@example.com'],
    ['tel link', 'tel:+15551234567'],
    ['javascript link', 'javascript:void(0)'],
    ['fragment-only link', '#top'],
    ['garbage string', 'not a url at all'],
    ['empty string', ''],
  ] as const;

  for (const policy of POLICIES) {
    describe(policy.id, () => {
      for (const [label, input] of nonCanonicalisable) {
        it(`leaves ${label} unchanged`, () => {
          expect(() => policy.apply(input, {})).not.toThrow();
          expect(policy.apply(input, {})).toBe(input);
        });
      }
    });
  }
});

describe('P0 — RFC-3986 minimal', () => {
  it('lowercases the scheme and host', () => {
    expect(P0.apply('HTTPS://Example.COM/Path', {})).toBe('https://example.com/Path');
  });

  it('strips the default port for http', () => {
    expect(P0.apply('http://example.com:80/path', {})).toBe('http://example.com/path');
  });

  it('strips the default port for https', () => {
    expect(P0.apply('https://example.com:443/path', {})).toBe('https://example.com/path');
  });

  it('keeps a non-default port', () => {
    expect(P0.apply('https://example.com:8080/path', {})).toBe('https://example.com:8080/path');
  });

  it('resolves single dot-segments', () => {
    expect(P0.apply('https://example.com/a/./b', {})).toBe('https://example.com/a/b');
  });

  it('resolves double dot-segments', () => {
    expect(P0.apply('https://example.com/a/b/../c', {})).toBe('https://example.com/a/c');
  });

  it('uppercases the hex digits of a percent-encoding that must stay encoded', () => {
    // %2f is a reserved character (/) — decoding it would change path
    // segment boundaries, so it must stay encoded, just with uppercase hex.
    expect(P0.apply('https://example.com/a%2fb', {})).toBe('https://example.com/a%2Fb');
  });

  it('decodes a percent-encoded unreserved character', () => {
    // %2D is '-', %5F is '_', %7E is '~' — all unreserved, safe to decode.
    expect(P0.apply('https://example.com/a%2Db%5Fc%7Ed', {})).toBe('https://example.com/a-b_c~d');
  });

  it('normalises percent-encoding case in the query string too', () => {
    expect(P0.apply('https://example.com/path?x=a%2fb', {})).toBe(
      'https://example.com/path?x=a%2Fb'
    );
  });

  it('strips the fragment', () => {
    expect(P0.apply('https://example.com/page#section', {})).toBe('https://example.com/page');
  });

  it('resolves a protocol-relative href by assuming https', () => {
    expect(P0.apply('//Example.com/Path', {})).toBe('https://example.com/Path');
  });

  it('is idempotent', () => {
    const once = P0.apply('HTTPS://Example.COM:443/a/../b%2dc#frag', {});
    expect(P0.apply(once, {})).toBe(once);
  });
});

describe('P2 — index files', () => {
  it('strips index.html and collapses the resulting trailing slash', () => {
    expect(P2.apply('https://example.com/blog/index.html', {})).toBe('https://example.com/blog');
  });

  it('strips index.php', () => {
    expect(P2.apply('https://example.com/app/index.php', {})).toBe('https://example.com/app');
  });

  it('strips default.aspx', () => {
    expect(P2.apply('https://example.com/legacy/default.aspx', {})).toBe(
      'https://example.com/legacy'
    );
  });

  it('matches index filenames case-insensitively', () => {
    expect(P2.apply('https://example.com/blog/INDEX.HTML', {})).toBe('https://example.com/blog');
  });

  it('does not strip a filename that merely contains "index"', () => {
    expect(P2.apply('https://example.com/blog/myindex.html', {})).toBe(
      'https://example.com/blog/myindex.html'
    );
  });

  it('does not strip a different extension named index', () => {
    expect(P2.apply('https://example.com/blog/index.htm', {})).toBe(
      'https://example.com/blog/index.htm'
    );
  });

  it('collapses the root index file to the root path', () => {
    expect(P2.apply('https://example.com/index.html', {})).toBe('https://example.com/');
  });

  it('is idempotent', () => {
    const once = P2.apply('https://example.com/blog/index.html', {});
    expect(P2.apply(once, {})).toBe(once);
  });
});

describe('P1 — trailing slash', () => {
  it('strips a trailing slash from a directory-style path', () => {
    expect(P1.apply('https://example.com/about/', {})).toBe('https://example.com/about');
  });

  it('leaves a path with no trailing slash unchanged', () => {
    expect(P1.apply('https://example.com/about', {})).toBe('https://example.com/about');
  });

  it('never adds a trailing slash to a file-style path', () => {
    expect(P1.apply('https://example.com/style.css', {})).toBe('https://example.com/style.css');
  });

  it('preserves the root path', () => {
    expect(P1.apply('https://example.com/', {})).toBe('https://example.com/');
  });

  it('strips a trailing slash from a nested directory path', () => {
    expect(P1.apply('https://example.com/blog/2024/', {})).toBe('https://example.com/blog/2024');
  });

  it('is idempotent', () => {
    const once = P1.apply('https://example.com/about/', {});
    expect(P1.apply(once, {})).toBe(once);
  });
});

describe('P3 — tracking params stripped', () => {
  it('strips a full utm_ chain', () => {
    expect(
      P3.apply(
        'https://example.com/p?utm_source=x&utm_medium=y&utm_campaign=z&utm_term=t&utm_content=c&id=5',
        {}
      )
    ).toBe('https://example.com/p?id=5');
  });

  it('strips fbclid', () => {
    expect(P3.apply('https://example.com/p?fbclid=abc123&page=2', {})).toBe(
      'https://example.com/p?page=2'
    );
  });

  it('strips gclid', () => {
    expect(P3.apply('https://example.com/p?gclid=xyz', {})).toBe('https://example.com/p');
  });

  it('strips ref', () => {
    expect(P3.apply('https://example.com/p?ref=twitter&id=1', {})).toBe(
      'https://example.com/p?id=1'
    );
  });

  it('strips source', () => {
    expect(P3.apply('https://example.com/p?source=email&id=9', {})).toBe(
      'https://example.com/p?id=9'
    );
  });

  it('matches tracking keys case-insensitively', () => {
    expect(P3.apply('https://example.com/p?UTM_Source=x&Ref=y&id=1', {})).toBe(
      'https://example.com/p?id=1'
    );
  });

  it('leaves no dangling "?" when every param is tracking', () => {
    expect(P3.apply('https://example.com/p?utm_source=x&fbclid=y', {})).toBe(
      'https://example.com/p'
    );
  });

  it('preserves non-tracking params untouched', () => {
    expect(P3.apply('https://example.com/p?id=5&page=2', {})).toBe(
      'https://example.com/p?id=5&page=2'
    );
  });

  it('recognises a tracking key even when percent-encoded, via P0 decoding first', () => {
    // %75 decodes to 'u' (unreserved), so P0 turns %75tm_source into
    // utm_source before P3 ever inspects the key.
    expect(P3.apply('https://example.com/p?%75tm_source=x&id=1', {})).toBe(
      'https://example.com/p?id=1'
    );
  });

  it('is idempotent', () => {
    const once = P3.apply('https://example.com/p?utm_source=x&id=1', {});
    expect(P3.apply(once, {})).toBe(once);
  });
});

describe('P4 — query normalised', () => {
  it('sorts remaining params by key', () => {
    expect(P4.apply('https://example.com/p?b=2&a=1', {})).toBe('https://example.com/p?a=1&b=2');
  });

  it('drops an empty-valued param', () => {
    expect(P4.apply('https://example.com/p?tracking=&id=5', {})).toBe('https://example.com/p?id=5');
  });

  it('drops a valueless param', () => {
    expect(P4.apply('https://example.com/p?flag&id=5', {})).toBe('https://example.com/p?id=5');
  });

  it('preserves relative order of duplicate keys after a stable sort', () => {
    expect(P4.apply('https://example.com/p?a=1&b=2&a=3', {})).toBe(
      'https://example.com/p?a=1&a=3&b=2'
    );
  });

  it('combines with P3: strips tracking, drops empty, sorts remaining', () => {
    expect(P4.apply('https://example.com/p?utm_source=x&b=2&a=1&tracking=', {})).toBe(
      'https://example.com/p?a=1&b=2'
    );
  });

  it('is idempotent', () => {
    const once = P4.apply('https://example.com/p?b=2&a=1&tracking=', {});
    expect(P4.apply(once, {})).toBe(once);
  });
});

describe('P5 — declared canonical + redirect chains', () => {
  it('behaves like P4 when there is no redirect chain and no declared canonical', () => {
    const raw = 'https://example.com/p?b=2&a=1';
    expect(P5.apply(raw, {})).toBe(P4.apply(raw, {}));
  });

  it('follows a 301 chain to the terminal URL', () => {
    const raw = 'https://example.com/old';
    const ctx = {
      redirectChain: [
        { url: 'https://example.com/old', status: 301 },
        { url: 'https://example.com/newer', status: 301 },
        { url: 'https://example.com/final', status: 200 },
      ],
    };
    expect(P5.apply(raw, ctx)).toBe('https://example.com/final');
  });

  it('does not hang or throw on a redirect loop, and falls back to the raw URL', () => {
    const raw = 'https://example.com/a';
    const ctx = {
      redirectChain: [
        { url: 'https://example.com/a', status: 301 },
        { url: 'https://example.com/b', status: 301 },
        { url: 'https://example.com/a', status: 301 },
      ],
    };
    expect(() => P5.apply(raw, ctx)).not.toThrow();
    expect(P5.apply(raw, ctx)).toBe('https://example.com/a');
  });

  it('honours a same-domain declared canonical', () => {
    const raw = 'https://example.com/p?utm_source=newsletter';
    const ctx = { relCanonical: 'https://example.com/p' };
    expect(P5.apply(raw, ctx)).toBe('https://example.com/p');
  });

  it('does NOT follow a cross-domain declared canonical', () => {
    const raw = 'https://example.com/p';
    const ctx = { relCanonical: 'https://other-domain.com/p' };
    expect(P5.apply(raw, ctx)).toBe('https://example.com/p');
  });

  it('resolves a relative declared canonical against the terminal URL', () => {
    const raw = 'https://example.com/blog/post?utm_source=x';
    const ctx = { relCanonical: '/blog/post' };
    expect(P5.apply(raw, ctx)).toBe('https://example.com/blog/post');
  });

  it('ignores a malformed declared canonical and falls back to the terminal URL', () => {
    const raw = 'https://example.com/p';
    // An unterminated IPv6 host literal — genuinely unparseable, even
    // against a base, unlike most strings (which WHATWG URL happily
    // resolves as a relative path).
    const ctx = { relCanonical: 'https://[::1' };
    expect(P5.apply(raw, ctx)).toBe('https://example.com/p');
  });

  it('applies the declared canonical to the terminal URL of a redirect chain', () => {
    const raw = 'https://example.com/old';
    const ctx = {
      redirectChain: [
        { url: 'https://example.com/old', status: 301 },
        { url: 'https://example.com/final?utm_source=x', status: 200 },
      ],
      relCanonical: 'https://example.com/final',
    };
    expect(P5.apply(raw, ctx)).toBe('https://example.com/final');
  });
});
