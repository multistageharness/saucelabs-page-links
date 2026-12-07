/**
 * Link extraction — the browser-side script run through WebDriver, and a
 * dependency-free HTML fallback for the `fetch` target.
 *
 * Both return the same shape so the crawler does not care which one ran.
 */

/** One hyperlink as found on a page. `href` is absolute (resolved by the browser or by `new URL`). */
export interface RawLink {
  href: string;
  text: string;
  rel?: string;
  target?: string;
}

/** What a page loader returns after navigating to a URL. */
export interface PageSnapshot {
  /** URL the browser ended up on after redirects. */
  finalUrl: string;
  title: string;
  links: RawLink[];
  /** Optional HTTP status (only the fetch loader knows it). */
  status?: number;
  /** Optional full-page PNG (browser loaders only). */
  screenshot?: Buffer;
  /** How the PNG was captured. */
  screenshotMethod?: ScreenshotMethod;
}

export type ScreenshotMethod = 'cdp' | 'resize' | 'viewport';

/**
 * JavaScript evaluated inside the page by WebDriver (`executeScript`).
 * Uses `a.href` so the browser resolves relative URLs and <base href> for us.
 * Keep this plain ES5-compatible JS: it runs in whatever browser Sauce provides.
 */
export const LINK_EXTRACT_SCRIPT = `
  var out = [];
  var seen = document.querySelectorAll('a[href], area[href]');
  for (var i = 0; i < seen.length; i++) {
    var a = seen[i];
    var href = a.href;
    if (typeof href !== 'string' || !href) continue;
    out.push({
      href: href,
      text: (a.textContent || a.getAttribute('aria-label') || a.getAttribute('title') || '').replace(/\\s+/g, ' ').trim().slice(0, 200),
      rel: a.getAttribute('rel') || undefined,
      target: a.getAttribute('target') || undefined
    });
  }
  return { finalUrl: document.location.href, title: document.title || '', links: out };
`;

const ANCHOR_RE = /<(a|area)\b([^>]*)>([\s\S]*?)<\/\1\s*>|<(a|area)\b([^>]*)\/?>/gi;
const ATTR_RE = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
const BASE_RE = /<base\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i;
const TITLE_RE = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i;

function attributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const m of raw.matchAll(ATTR_RE)) {
    attrs[m[1]!.toLowerCase()] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? '');
  }
  return attrs;
}

export function decodeEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&(amp|lt|gt|quot|apos|nbsp);/g, (_, name: string) =>
      ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' })[name]!,
    );
}

function stripTags(html: string): string {
  return decodeEntities(html.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim().slice(0, 200);
}

/**
 * Extract anchors from raw HTML without a DOM. Good enough for the no-browser
 * `fetch` target and for tests; the WebDriver path is authoritative because the
 * browser resolves scripts, <base>, and dynamically inserted links.
 */
export function parseHtmlLinks(html: string, pageUrl: string): PageSnapshot {
  const baseMatch = BASE_RE.exec(html);
  let base = pageUrl;
  const baseHref = baseMatch?.[1] ?? baseMatch?.[2] ?? baseMatch?.[3];
  if (baseHref) {
    try {
      base = new URL(decodeEntities(baseHref), pageUrl).href;
    } catch {
      /* keep page URL as base */
    }
  }
  const links: RawLink[] = [];
  for (const m of html.matchAll(ANCHOR_RE)) {
    const attrs = attributes(m[2] ?? m[5] ?? '');
    const href = attrs['href'];
    if (!href) continue;
    let absolute: string;
    try {
      absolute = new URL(href.trim(), base).href;
    } catch {
      continue;
    }
    const link: RawLink = { href: absolute, text: stripTags(m[3] ?? '') || attrs['aria-label'] || attrs['title'] || '' };
    if (attrs['rel']) link.rel = attrs['rel'];
    if (attrs['target']) link.target = attrs['target'];
    links.push(link);
  }
  const titleMatch = TITLE_RE.exec(html);
  return { finalUrl: pageUrl, title: titleMatch ? stripTags(titleMatch[1]!) : '', links };
}
