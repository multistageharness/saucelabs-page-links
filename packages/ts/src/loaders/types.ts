import type { PageSnapshot } from '../extract.ts';

/**
 * A page loader navigates to a URL and reports the links on the resulting page.
 * Implementations: WebDriver (Sauce Labs or local browser) and plain fetch.
 * The crawler owns the loop; loaders own the browser/session.
 */
export interface PageLoader {
  /** Human-readable name written to run.json ("sauce", "local", "fetch", …). */
  readonly name: string;
  /** Called once before the first page. */
  open?(): Promise<void>;
  load(url: string): Promise<PageSnapshot>;
  /** Called once after the last page, with the crawl verdict. Must not throw on cleanup problems. */
  close?(result: { passed: boolean; summary: string }): Promise<LoaderCloseInfo | void>;
}

/** Extra facts a loader can report at close time (e.g. the Sauce job). */
export interface LoaderCloseInfo {
  jobId?: string;
  jobUrl?: string;
  jobStatus?: string;
  jobPassed?: boolean | null;
}
