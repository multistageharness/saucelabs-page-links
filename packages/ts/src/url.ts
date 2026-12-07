/**
 * URL helpers — normalization, deterministic page ids and crawl scope.
 *
 * Two links that differ only in fragment, host case, default port or a trailing
 * slash point at the same page, so they must map to the same node. `pageIdFor`
 * hashes the normalized URL, which makes ids stable across runs (diff-able output).
 */

import { createHash } from 'node:crypto';

/** Which discovered links the crawler is allowed to follow. */
export type CrawlScope = 'same-origin' | 'same-site' | 'any';

export const CRAWL_SCOPES: readonly CrawlScope[] = ['same-origin', 'same-site', 'any'];

export function isCrawlScope(value: unknown): value is CrawlScope {
  return typeof value === 'string' && (CRAWL_SCOPES as readonly string[]).includes(value);
}

/** True for the only schemes a browser can navigate to and we are willing to crawl. */
export function isHttpUrl(url: URL): boolean {
  return url.protocol === 'http:' || url.protocol === 'https:';
}

/**
 * Canonical form of a URL for identity purposes. Returns `null` when the input
 * cannot be parsed (relative hrefs must be resolved against a base first).
 */
export function normalizeUrl(input: string | URL, base?: string | URL): URL | null {
  let url: URL;
  try {
    url = base === undefined ? new URL(String(input)) : new URL(String(input), base);
  } catch {
    return null;
  }
  url.hash = '';
  url.hostname = url.hostname.toLowerCase();
  if ((url.protocol === 'http:' && url.port === '80') || (url.protocol === 'https:' && url.port === '443')) {
    url.port = '';
  }
  // Treat "/docs" and "/docs/" as the same page; keep the bare root "/" untouched.
  if (url.pathname.length > 1 && url.pathname.endsWith('/')) {
    url.pathname = url.pathname.slice(0, -1);
  }
  return url;
}

/** Deterministic, short page id derived from the normalized URL. */
export function pageIdFor(normalized: URL | string): string {
  const href = typeof normalized === 'string' ? normalized : normalized.href;
  return 'p_' + createHash('sha256').update(href).digest('hex').slice(0, 12);
}

/**
 * Registrable domain approximation (eTLD+1) used by the `same-site` scope.
 * Handles the common two-level public suffixes (co.uk, com.au, …) heuristically
 * without shipping the public suffix list. IP literals and localhost are returned as-is.
 */
export function registrableDomain(hostname: string): string {
  const host = hostname.toLowerCase();
  if (host === 'localhost' || /^[\d.]+$/.test(host) || host.includes(':')) return host;
  const labels = host.split('.').filter(Boolean);
  if (labels.length <= 2) return labels.join('.');
  const [tld, sld] = [labels.at(-1)!, labels.at(-2)!];
  const twoLevelSuffix = tld.length === 2 && sld.length <= 3 && /^(co|com|org|net|gov|edu|ac|or|ne|go|gob|nom)$/.test(sld);
  return labels.slice(twoLevelSuffix ? -3 : -2).join('.');
}

/** Decide whether `candidate` may be crawled given the start page and scope. */
export function isInScope(candidate: URL, root: URL, scope: CrawlScope): boolean {
  if (!isHttpUrl(candidate)) return false;
  switch (scope) {
    case 'any':
      return true;
    case 'same-origin':
      return candidate.origin === root.origin;
    case 'same-site':
      return registrableDomain(candidate.hostname) === registrableDomain(root.hostname);
  }
}
