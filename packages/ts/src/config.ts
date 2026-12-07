/**
 * Configuration — CLI flags over environment variables over defaults.
 * Everything is plain data so the same object can be written into run.json
 * (credentials are resolved separately and never end up there).
 */

import { existsSync } from 'node:fs';
import path from 'node:path';

import { CRAWL_SCOPES, isCrawlScope, type CrawlScope } from './url.ts';

export type CrawlTarget = 'sauce' | 'local' | 'fetch';
export const CRAWL_TARGETS: readonly CrawlTarget[] = ['sauce', 'local', 'fetch'];

export interface CrawlConfig {
  startUrl: string;
  maxDepth: number;
  maxPages: number;
  scope: CrawlScope;
  outDir: string;
  pageTimeoutMs: number;
  target: CrawlTarget;
  runId?: string;
  /** Full-page screenshot per page (browser targets only). */
  screenshots: boolean;
  /** Browser settings (sauce + local). */
  browserName: string;
  browserVersion: string;
  platformName: string;
  /** Sauce only. */
  region: string;
  build: string;
  keychainService: string;
  verbose: boolean;
}

export const DEFAULTS = Object.freeze({
  startUrl: 'https://www.google.com/',
  maxDepth: 1,
  maxPages: 25,
  scope: 'same-origin' as CrawlScope,
  outDir: './output',
  pageTimeoutMs: 30_000,
  target: 'fetch' as CrawlTarget,
  browserName: 'chrome',
  browserVersion: 'latest',
  platformName: 'Windows 11',
  region: 'us-west-1',
  keychainService: 'saucelabs',
});

export const HELP = `sauce-crawl — load a site in a Sauce Labs browser, capture the links on every page as JSONL, build a page graph.

Usage: node src/cli.ts [--url URL] [--depth N] [--max-pages N] [--scope same-origin|same-site|any]
                       [--target sauce|local|fetch] [--out DIR] [--run-id ID] [--timeout MS]
                       [--browser NAME] [--browser-version V] [--platform NAME] [--region R] [--build ID] [-v]

  --url URL              start page (env CRAWL_URL, default ${DEFAULTS.startUrl})
  --depth N              link hops from the start page; 0 = start page only (env CRAWL_DEPTH, default ${DEFAULTS.maxDepth})
  --max-pages N          cap on pages loaded per run (env CRAWL_MAX_PAGES, default ${DEFAULTS.maxPages})
  --scope S              which links to follow (env CRAWL_SCOPE, default ${DEFAULTS.scope})
  --target T             sauce = Sauce Labs browser, local = Chrome on this machine, fetch = no browser (env CRAWL_TARGET, default ${DEFAULTS.target})
  --out DIR              output root; a folder per run is created inside (env CRAWL_OUT_DIR, default ${DEFAULTS.outDir})
  --run-id ID            name of the run folder (default <host>-<timestamp>)
  --no-screenshots       skip the full-page screenshot per page (env CRAWL_SCREENSHOTS=0); sauce/local only
  --timeout MS           per-page navigation timeout (env CRAWL_PAGE_TIMEOUT_MS, default ${DEFAULTS.pageTimeoutMs})
  --browser NAME         BROWSER_NAME (default ${DEFAULTS.browserName});  --browser-version V  BROWSER_VERSION (default ${DEFAULTS.browserVersion})
  --platform NAME        PLATFORM_NAME, Sauce only (default "${DEFAULTS.platformName}")
  --region R             SAUCE_REGION (default ${DEFAULTS.region});  --build ID  BUILD_ID (default timestamp)
  -v, --verbose          log every page as it is crawled
  -h, --help             this text

  node src/cli.ts verify <runDir>   re-verify an existing run folder (writes verification.json, exit 1 on issues)
  node src/cli.ts report <runDir>   re-render report.md from run.json + nodes.jsonl + edges.jsonl, then verify

Sauce credentials: SAUCE_USERNAME / SAUCE_ACCESS_KEY from the environment, else the macOS keychain (service SAUCE_KEYCHAIN_SERVICE, default saucelabs).
Output: <out>/<run-id>/{run.json, nodes.jsonl, edges.jsonl, pages/<pageId>.jsonl, screenshots/<pageId>.png}  ← source of truth
        + derived: graph.json, graph.dot, report.md (human), verification.json (report ↔ records proof)
`;

export interface ParsedArgs {
  flags: Record<string, string | boolean>;
  positional: string[];
}

export function parseArgs(argv: readonly string[]): ParsedArgs {
  const flags: Record<string, string | boolean> = {};
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--') {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq !== -1) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1);
        continue;
      }
      const name = arg.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--') && next !== '-v' && next !== '-h') {
        flags[name] = next;
        i++;
      } else {
        flags[name] = true;
      }
    } else if (arg === '-v') {
      flags['verbose'] = true;
    } else if (arg === '-h') {
      flags['help'] = true;
    } else {
      positional.push(arg);
    }
  }
  return { flags, positional };
}

function str(flag: string | boolean | undefined, envValue: string | undefined, fallback: string): string {
  if (typeof flag === 'string' && flag !== '') return flag;
  if (envValue !== undefined && envValue.trim() !== '') return envValue.trim();
  return fallback;
}

function int(name: string, flag: string | boolean | undefined, envValue: string | undefined, fallback: number, min: number): number {
  const raw = typeof flag === 'string' ? flag : envValue && envValue.trim() !== '' ? envValue.trim() : undefined;
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min) throw new Error(`${name} must be an integer >= ${min}, got "${raw}"`);
  return n;
}

/** Build the config from argv + env. Throws a readable error on invalid input. */
export function buildConfig(argv: readonly string[], env: NodeJS.ProcessEnv = process.env): CrawlConfig {
  const { flags, positional } = parseArgs(argv);
  const scope = str(flags['scope'], env.CRAWL_SCOPE, DEFAULTS.scope);
  if (!isCrawlScope(scope)) throw new Error(`--scope must be one of ${CRAWL_SCOPES.join(', ')}, got "${scope}"`);
  const target = str(flags['target'], env.CRAWL_TARGET, DEFAULTS.target);
  if (!(CRAWL_TARGETS as readonly string[]).includes(target)) throw new Error(`--target must be one of ${CRAWL_TARGETS.join(', ')}, got "${target}"`);
  const startUrl = str(flags['url'], env.CRAWL_URL, positional[0] ?? DEFAULTS.startUrl);
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const runId = typeof flags['run-id'] === 'string' ? flags['run-id'] : env.CRAWL_RUN_ID?.trim() || undefined;
  return {
    startUrl,
    maxDepth: int('--depth', flags['depth'], env.CRAWL_DEPTH, DEFAULTS.maxDepth, 0),
    maxPages: int('--max-pages', flags['max-pages'], env.CRAWL_MAX_PAGES, DEFAULTS.maxPages, 1),
    scope,
    outDir: str(flags['out'], env.CRAWL_OUT_DIR, DEFAULTS.outDir),
    pageTimeoutMs: int('--timeout', flags['timeout'], env.CRAWL_PAGE_TIMEOUT_MS, DEFAULTS.pageTimeoutMs, 1000),
    target: target as CrawlTarget,
    ...(runId ? { runId } : {}),
    screenshots: flags['no-screenshots'] !== true && flags['screenshots'] !== 'false' && env.CRAWL_SCREENSHOTS !== '0' && env.CRAWL_SCREENSHOTS !== 'false',
    browserName: str(flags['browser'], env.BROWSER_NAME, DEFAULTS.browserName),
    browserVersion: str(flags['browser-version'], env.BROWSER_VERSION, DEFAULTS.browserVersion),
    platformName: str(flags['platform'], env.PLATFORM_NAME, DEFAULTS.platformName),
    region: str(flags['region'], env.SAUCE_REGION, DEFAULTS.region),
    build: `${'v300-link-crawler'}-${str(flags['build'], env.BUILD_ID, timestamp)}`,
    keychainService: str(undefined, env.SAUCE_KEYCHAIN_SERVICE, DEFAULTS.keychainService),
    verbose: flags['verbose'] === true || env.CRAWL_VERBOSE === '1',
  };
}

/**
 * Load `.env` files the way the examples in this repo do: ENV_FILE, then ./.env,
 * then ../.env (v300 root), then ../../.env (repo root). Existing variables win.
 */
export function loadEnvFiles(cwd = process.cwd(), env: NodeJS.ProcessEnv = process.env): string[] {
  const candidates = [env.ENV_FILE, path.join(cwd, '.env'), path.join(cwd, '..', '.env'), path.join(cwd, '..', '..', '.env')];
  const loaded: string[] = [];
  for (const file of candidates) {
    if (file && existsSync(file)) {
      process.loadEnvFile(file);
      loaded.push(file);
    }
  }
  return loaded;
}
