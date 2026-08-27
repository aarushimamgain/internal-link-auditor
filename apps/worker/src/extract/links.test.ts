import * as cheerio from 'cheerio';
import { describe, expect, it } from 'vitest';
import { extractLinks } from './links.js';

const PAGE_URL = 'https://example.com/blog/post';

describe('extractLinks', () => {
  it('persists href exactly as authored, uppercase and all', () => {
    const $ = cheerio.load('<a href="/About-Us/">About</a>');
    const [link] = extractLinks($, PAGE_URL);
    expect(link?.hrefRaw).toBe('/About-Us/');
  });

  it('resolves relative hrefs to absolute for the frontier without altering case or trailing slash', () => {
    const $ = cheerio.load('<a href="/About-Us/">About</a>');
    const [link] = extractLinks($, PAGE_URL);
    expect(link?.resolvedUrl).toBe('https://example.com/About-Us/');
  });

  it('resolves a mailto href to itself rather than dropping it', () => {
    const $ = cheerio.load('<a href="mailto:hi@example.com">Email</a>');
    const [link] = extractLinks($, PAGE_URL);
    expect(link?.hrefRaw).toBe('mailto:hi@example.com');
    expect(link?.resolvedUrl).toBe('mailto:hi@example.com');
  });

  it('skips an <a> with no href attribute', () => {
    const $ = cheerio.load('<a name="anchor">Jump target</a><a href="/x">Real link</a>');
    const links = extractLinks($, PAGE_URL);
    expect(links).toHaveLength(1);
    expect(links[0]?.hrefRaw).toBe('/x');
  });

  it('collapses and trims anchor text whitespace', () => {
    const $ = cheerio.load('<a href="/x">\n  Read   more \n</a>');
    const [link] = extractLinks($, PAGE_URL);
    expect(link?.anchorText).toBe('Read more');
  });

  it('splits rel into individual tokens', () => {
    const $ = cheerio.load('<a href="/x" rel="nofollow noopener">x</a>');
    const [link] = extractLinks($, PAGE_URL);
    expect(link?.relAttrs).toEqual(['nofollow', 'noopener']);
  });

  it('reports relAttrs as null when there is no rel attribute', () => {
    const $ = cheerio.load('<a href="/x">x</a>');
    const [link] = extractLinks($, PAGE_URL);
    expect(link?.relAttrs).toBeNull();
  });

  it('assigns position index in document order across different containers', () => {
    const html = `
      <nav><a href="/a">a</a></nav>
      <main><a href="/b">b</a><a href="/c">c</a></main>
      <footer><a href="/d">d</a></footer>
    `;
    const $ = cheerio.load(html);
    const links = extractLinks($, PAGE_URL);
    expect(links.map((l) => l.hrefRaw)).toEqual(['/a', '/b', '/c', '/d']);
    expect(links.map((l) => l.positionIndex)).toEqual([0, 1, 2, 3]);
  });

  it('tags dom_context using the nearest semantic ancestor', () => {
    const html = `
      <nav><a href="/a">a</a></nav>
      <header><a href="/b">b</a></header>
      <footer><a href="/c">c</a></footer>
      <main><a href="/d">d</a></main>
      <aside><a href="/e">e</a></aside>
      <div><a href="/f">f</a></div>
    `;
    const $ = cheerio.load(html);
    const links = extractLinks($, PAGE_URL);
    const context = Object.fromEntries(links.map((l) => [l.hrefRaw, l.domContext]));
    expect(context).toEqual({
      '/a': 'nav',
      '/b': 'header',
      '/c': 'footer',
      '/d': 'main',
      '/e': 'aside',
      '/f': 'unknown',
    });
  });

  it('picks the nearest semantic ancestor, not the outermost one', () => {
    // A link inside a <header> that itself lives inside <main> — nearest
    // wins, so this should be 'header', not 'main'.
    const html = '<main><header><a href="/x">x</a></header></main>';
    const $ = cheerio.load(html);
    const [link] = extractLinks($, PAGE_URL);
    expect(link?.domContext).toBe('header');
  });
});
