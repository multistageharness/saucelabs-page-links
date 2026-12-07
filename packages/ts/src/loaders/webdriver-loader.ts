/**
 * WebDriver loader — one browser session for the whole crawl, either on Sauce Labs
 * (remote hub, job named/built/tagged, verdict set with `sauce:job-result` and
 * confirmed over REST) or on this machine (Selenium Manager finds the driver).
 *
 * The loader only needs four driver methods, so tests inject a fake instead of a browser.
 */

import { LINK_EXTRACT_SCRIPT, type PageSnapshot, type RawLink, type ScreenshotMethod } from '../extract.ts';
import { jobUrl, sauceCapabilities, sauceEndpoints, waitForJob, type SauceCredentials, type SauceSessionConfig } from '../sauce.ts';
import type { LoaderCloseInfo, PageLoader } from './types.ts';

/** The slice of selenium-webdriver's WebDriver this loader uses. */
export interface WindowRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DriverLike {
  get(url: string): Promise<void>;
  executeScript<T>(script: string): Promise<T>;
  getSession(): Promise<{ getId(): string }>;
  quit(): Promise<void>;
  /** Base64 PNG of the current viewport. */
  takeScreenshot(): Promise<string>;
  /** Chromium only (selenium's chrome.Driver, also when remote): raw DevTools command. */
  sendAndGetDevToolsCommand?(cmd: string, params?: Record<string, unknown>): Promise<unknown>;
  manage(): {
    setTimeouts(t: { pageLoad?: number; script?: number }): Promise<void>;
    window(): { getRect(): Promise<WindowRect>; setRect(rect: Partial<WindowRect>): Promise<WindowRect> };
  };
}

/** Measures the rendered document so the window can be grown to its full height. */
export const PAGE_SIZE_SCRIPT = `
  var d = document.documentElement, b = document.body || d;
  return {
    width: Math.max(d.scrollWidth, b.scrollWidth, d.clientWidth),
    height: Math.max(d.scrollHeight, b.scrollHeight, d.clientHeight),
    innerWidth: window.innerWidth, innerHeight: window.innerHeight
  };
`;

/** Browsers refuse absurd window sizes; cap the full-page height (very long pages are cut here). */
export const MAX_SCREENSHOT_HEIGHT = 10_000;

export type DriverFactory = () => Promise<DriverLike>;

export interface WebDriverLoaderOptions {
  /** Creates the browser session; built-ins: createSauceDriver / createLocalDriver. */
  createDriver: DriverFactory;
  name: string;
  pageTimeoutMs?: number;
  /** Take a full-page PNG of every page (default true). */
  screenshots?: boolean;
  /** When set, the job verdict is reported to Sauce and read back after quit. */
  sauce?: { credentials: SauceCredentials; region: string; waitForJobImpl?: typeof waitForJob };
  log?: (message: string) => void;
}

export class WebDriverLoader implements PageLoader {
  readonly name: string;
  readonly #opts: WebDriverLoaderOptions;
  #driver: DriverLike | undefined;
  #sessionId: string | undefined;

  constructor(opts: WebDriverLoaderOptions) {
    this.name = opts.name;
    this.#opts = opts;
  }

  get sessionId(): string | undefined {
    return this.#sessionId;
  }

  async open(): Promise<void> {
    this.#driver = await this.#opts.createDriver();
    this.#sessionId = (await this.#driver.getSession()).getId();
    const t = this.#opts.pageTimeoutMs ?? 30_000;
    await this.#driver.manage().setTimeouts({ pageLoad: t, script: Math.min(t, 30_000) });
    this.#opts.log?.(`session ${this.#sessionId} (${this.name})`);
  }

  async load(url: string): Promise<PageSnapshot> {
    if (!this.#driver) await this.open();
    const driver = this.#driver!;
    await driver.get(url);
    const raw = await driver.executeScript<{ finalUrl?: string; title?: string; links?: RawLink[] }>(LINK_EXTRACT_SCRIPT);
    const snapshot: PageSnapshot = {
      finalUrl: typeof raw?.finalUrl === 'string' && raw.finalUrl ? raw.finalUrl : url,
      title: typeof raw?.title === 'string' ? raw.title : '',
      links: Array.isArray(raw?.links) ? raw.links.filter((l) => l && typeof l.href === 'string') : [],
    };
    if (this.#opts.screenshots !== false) {
      const shot = await this.fullPageScreenshot(driver);
      if (shot) {
        snapshot.screenshot = shot.png;
        snapshot.screenshotMethod = shot.method;
      }
    }
    return snapshot;
  }

  /**
   * Full-page capture, best method first:
   *  1. Chromium DevTools `Page.captureScreenshot` with `captureBeyondViewport` — exact full page,
   *     works through the Sauce hub (it proxies `/goog/cdp/execute`) and locally.
   *  2. Grow the window to the document height, `takeScreenshot`, restore. Works on any browser
   *     but is limited by the screen resolution of the machine/VM.
   *  3. Plain viewport screenshot.
   */
  async fullPageScreenshot(driver: DriverLike): Promise<{ png: Buffer; method: ScreenshotMethod } | undefined> {
    if (typeof driver.sendAndGetDevToolsCommand === 'function') {
      try {
        const png = await this.cdpScreenshot(driver);
        if (png) return { png, method: 'cdp' };
      } catch (err) {
        this.#opts.log?.(`CDP screenshot failed, using window resize: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return this.resizeScreenshot(driver);
  }

  async cdpScreenshot(driver: DriverLike): Promise<Buffer | undefined> {
    const cdp = driver.sendAndGetDevToolsCommand!.bind(driver);
    const metrics = (await cdp('Page.getLayoutMetrics', {})) as { cssContentSize?: { width: number; height: number }; contentSize?: { width: number; height: number } };
    const size = metrics.cssContentSize ?? metrics.contentSize;
    if (!size || !size.width || !size.height) return undefined;
    const height = Math.min(Math.ceil(size.height), MAX_SCREENSHOT_HEIGHT);
    const shot = (await cdp('Page.captureScreenshot', {
      format: 'png',
      captureBeyondViewport: true,
      clip: { x: 0, y: 0, width: Math.ceil(size.width), height, scale: 1 },
    })) as { data?: string };
    return shot?.data ? Buffer.from(shot.data, 'base64') : undefined;
  }

  async resizeScreenshot(driver: DriverLike): Promise<{ png: Buffer; method: ScreenshotMethod } | undefined> {
    let original: WindowRect | undefined;
    let resized = false;
    try {
      const size = await driver.executeScript<{ width: number; height: number; innerWidth: number; innerHeight: number }>(PAGE_SIZE_SCRIPT);
      original = await driver.manage().window().getRect();
      const chromeH = Math.max(0, original.height - (size.innerHeight || original.height));
      const chromeW = Math.max(0, original.width - (size.innerWidth || original.width));
      const targetH = Math.min(size.height, MAX_SCREENSHOT_HEIGHT) + chromeH;
      const targetW = Math.max(original.width, Math.min(size.width, 1920) + chromeW);
      if (targetH > original.height || targetW > original.width) {
        await driver.manage().window().setRect({ width: targetW, height: targetH });
        resized = true;
        // Let the layout settle after the resize before capturing.
        await new Promise((r) => setTimeout(r, 250));
      }
    } catch (err) {
      this.#opts.log?.(`full-page resize failed, using viewport: ${err instanceof Error ? err.message : String(err)}`);
    }
    let png: Buffer | undefined;
    try {
      png = Buffer.from(await driver.takeScreenshot(), 'base64');
    } catch (err) {
      this.#opts.log?.(`screenshot failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (original && resized) {
      try {
        await driver.manage().window().setRect({ width: original.width, height: original.height });
      } catch {
        /* keep the enlarged window */
      }
    }
    return png ? { png, method: resized ? 'resize' : 'viewport' } : undefined;
  }

  async close(result: { passed: boolean; summary: string }): Promise<LoaderCloseInfo | void> {
    const driver = this.#driver;
    if (!driver) return;
    this.#driver = undefined;
    const info: LoaderCloseInfo = {};
    if (this.#sessionId) info.jobId = this.#sessionId;
    if (this.#opts.sauce) {
      try {
        // Sauce intercepts this script and records the job verdict shown in the dashboard.
        await driver.executeScript(`sauce:job-result=${result.passed ? 'passed' : 'failed'}`);
        await driver.executeScript(`sauce:context=${JSON.stringify(result.summary)}`);
      } catch (err) {
        this.#opts.log?.(`could not set sauce:job-result: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    try {
      await driver.quit();
    } catch (err) {
      this.#opts.log?.(`driver.quit failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (this.#opts.sauce && this.#sessionId) {
      const { credentials, region } = this.#opts.sauce;
      info.jobUrl = jobUrl(region, this.#sessionId);
      try {
        const job = await (this.#opts.sauce.waitForJobImpl ?? waitForJob)(credentials, region, this.#sessionId);
        info.jobStatus = job.status;
        info.jobPassed = job.passed ?? null;
      } catch (err) {
        this.#opts.log?.(`could not read job back: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return info;
  }
}

/** Remote session on the Sauce Labs hub for the configured region. */
export function createSauceDriver(cfg: SauceSessionConfig): DriverFactory {
  return async () => {
    const { Builder } = await import('selenium-webdriver');
    const driver = await new Builder().usingServer(sauceEndpoints(cfg.region).hub).withCapabilities(sauceCapabilities(cfg)).build();
    return driver as unknown as DriverLike;
  };
}

/** Local browser; Selenium Manager downloads a matching driver on first use. */
export function createLocalDriver(browserName: string, headless = true): DriverFactory {
  return async () => {
    const selenium = await import('selenium-webdriver');
    const builder = new selenium.Builder().forBrowser(browserName);
    if (headless && browserName === 'chrome') {
      const chrome = await import('selenium-webdriver/chrome.js');
      // @types/selenium-webdriver resolves chrome.js to the chromium base types; the runtime object is the right one.
      const options = new chrome.Options().addArguments('--headless=new', '--window-size=1280,900');
      builder.setChromeOptions(options as unknown as Parameters<typeof builder.setChromeOptions>[0]);
    } else if (headless && browserName === 'firefox') {
      const firefox = await import('selenium-webdriver/firefox.js');
      builder.setFirefoxOptions(new firefox.Options().addArguments('-headless'));
    }
    const driver = await builder.build();
    return driver as unknown as DriverLike;
  };
}
