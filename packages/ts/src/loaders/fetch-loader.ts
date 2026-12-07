/**
 * No-browser loader: HTTP GET + anchor parsing. Needs no credentials and no
 * driver, so it is the offline/CI way to exercise the whole pipeline. It cannot
 * see links that JavaScript adds after load — use the WebDriver loader for that.
 */

import { parseHtmlLinks, type PageSnapshot } from '../extract.ts';
import type { PageLoader } from './types.ts';

export interface FetchLoaderOptions {
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  userAgent?: string;
}

export class FetchLoader implements PageLoader {
  readonly name = 'fetch';
  readonly #timeoutMs: number;
  readonly #fetch: typeof fetch;
  readonly #userAgent: string;

  constructor(opts: FetchLoaderOptions = {}) {
    this.#timeoutMs = opts.timeoutMs ?? 30_000;
    this.#fetch = opts.fetchImpl ?? fetch;
    this.#userAgent = opts.userAgent ?? 'Mozilla/5.0 (compatible; v300-link-crawler/3.0; +https://github.com/multistageharness-com/RCM-saucelab)';
  }

  async load(url: string): Promise<PageSnapshot> {
    const res = await this.#fetch(url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(this.#timeoutMs),
      headers: { 'user-agent': this.#userAgent, accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1' },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`.trim());
    const type = res.headers.get('content-type') ?? '';
    if (type && !/html|xml/i.test(type)) {
      return { finalUrl: res.url || url, title: '', links: [], status: res.status };
    }
    const html = await res.text();
    const snapshot = parseHtmlLinks(html, res.url || url);
    snapshot.status = res.status;
    return snapshot;
  }
}
