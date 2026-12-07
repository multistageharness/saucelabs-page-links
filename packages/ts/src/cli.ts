#!/usr/bin/env node
/**
 * CLI entry point. `node src/cli.ts --help` for usage.
 * Exit codes: 0 crawl passed, 1 crawl ran but a page failed (or the Sauce job did not
 * record passed=true), 2 configuration/credential error.
 */

import { buildConfig, HELP, loadEnvFiles, type CrawlConfig } from './config.ts';
import { crawl, defaultRunId, type CrawlResult } from './crawler.ts';
import { requireCredentials } from './credentials.ts';
import { FetchLoader } from './loaders/fetch-loader.ts';
import type { PageLoader } from './loaders/types.ts';
import { createLocalDriver, createSauceDriver, WebDriverLoader } from './loaders/webdriver-loader.ts';
import { FileOutputWriter } from './output.ts';
import { jobName } from './sauce.ts';
import { renderReport } from './report.ts';
import { formatVerification, verifyRun } from './verify.ts';
import { parseJsonl } from './output.ts';
import type { GraphEdge, GraphNode } from './graph.ts';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export async function makeLoader(cfg: CrawlConfig, log: (m: string) => void): Promise<PageLoader> {
  switch (cfg.target) {
    case 'fetch':
      return new FetchLoader({ timeoutMs: cfg.pageTimeoutMs });
    case 'local':
      return new WebDriverLoader({ name: 'local', createDriver: createLocalDriver(cfg.browserName), pageTimeoutMs: cfg.pageTimeoutMs, screenshots: cfg.screenshots, log });
    case 'sauce': {
      const credentials = await requireCredentials({ keychainService: cfg.keychainService });
      return new WebDriverLoader({
        name: 'sauce',
        pageTimeoutMs: cfg.pageTimeoutMs,
        screenshots: cfg.screenshots,
        log,
        sauce: { credentials, region: cfg.region },
        createDriver: createSauceDriver({
          ...credentials,
          region: cfg.region,
          browserName: cfg.browserName,
          browserVersion: cfg.browserVersion,
          platformName: cfg.platformName,
          build: cfg.build,
          name: jobName(cfg.startUrl, cfg.maxDepth),
        }),
      });
    }
  }
}

export function summarize(result: CrawlResult): string {
  const lines = [
    `run      ${result.runId}  (${result.loader}, ${result.durationMs} ms)`,
    `start    ${result.startUrl}  depth<=${result.maxDepth}  scope=${result.scope}  max-pages=${result.maxPages}`,
    `pages    ${result.stats.visited} visited, ${result.pagesFailed} failed, ${result.stats.frontier} on the frontier (${result.frontierByDepth} by depth, ${result.frontierByCap} by cap)`,
    `links    ${result.linksCaptured} captured, ${result.stats.edges} in-scope edges, ${result.stats.leaves} leaf pages, deepest level ${result.stats.maxDepthReached}`,
    `shots    ${result.screenshots} full-page screenshots in ${result.output.screenshotsDir}`,
    `output   ${result.output.runDir}  (source of truth: run.json + *.jsonl; human report: report.md)`,
  ];
  if (result.job?.jobUrl) lines.push(`sauce    ${result.job.jobUrl}  status=${result.job.jobStatus ?? '?'} passed=${result.job.jobPassed ?? '?'}`);
  for (const e of result.errors) lines.push(`error    ${e.url}: ${e.error}`);
  lines.push(`${result.passed ? 'RESULT   PASSED' : 'RESULT   FAILED'}  [C-verdict]`);
  return lines.join('\n');
}

/** `verify <runDir>`: re-check an existing run folder; `report <runDir>`: re-render report.md from the records, then verify. */
export function runSubcommand(cmd: string, runDir: string): number {
  if (cmd === 'report') {
    const run = JSON.parse(readFileSync(path.join(runDir, 'run.json'), 'utf8'));
    const nodes = parseJsonl<GraphNode>(readFileSync(path.join(runDir, 'nodes.jsonl'), 'utf8'));
    const edges = parseJsonl<GraphEdge>(readFileSync(path.join(runDir, 'edges.jsonl'), 'utf8'));
    writeFileSync(path.join(runDir, 'report.md'), renderReport(run, nodes, edges));
    process.stdout.write(`report   ${path.join(runDir, 'report.md')} re-rendered from run.json + nodes.jsonl + edges.jsonl\n`);
  }
  const v = verifyRun(runDir);
  process.stdout.write(formatVerification(v) + '\n');
  return v.ok ? 0 : 1;
}

export async function main(argv = process.argv.slice(2)): Promise<number> {
  if (argv.includes('--help') || argv.includes('-h')) {
    process.stdout.write(HELP);
    return 0;
  }
  if ((argv[0] === 'verify' || argv[0] === 'report') && argv[1]) return runSubcommand(argv[0], path.resolve(argv[1]));
  loadEnvFiles();
  let cfg: CrawlConfig;
  try {
    cfg = buildConfig(argv);
  } catch (err) {
    process.stderr.write(`config error: ${err instanceof Error ? err.message : String(err)}\n\n${HELP}`);
    return 2;
  }
  const log = (m: string) => process.stderr.write(m + '\n');
  let loader: PageLoader;
  try {
    loader = await makeLoader(cfg, log);
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    return 2;
  }
  const runId = cfg.runId ?? defaultRunId(cfg.startUrl);
  const writer = new FileOutputWriter(cfg.outDir, runId);
  const result = await crawl(
    { startUrl: cfg.startUrl, maxDepth: cfg.maxDepth, maxPages: cfg.maxPages, scope: cfg.scope, runId, log: cfg.verbose ? log : undefined },
    loader,
    writer,
  );
  process.stdout.write(summarize(result) + '\n');
  const verification = verifyRun(writer.paths.runDir);
  process.stdout.write(formatVerification(verification) + '\n');
  const sauceOk = cfg.target !== 'sauce' || result.job?.jobPassed !== false;
  return result.passed && sauceOk && verification.ok ? 0 : 1;
}

const invokedDirectly = process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href;
if (invokedDirectly) {
  main().then(
    (code) => process.exit(code),
    (err) => {
      process.stderr.write(`${err instanceof Error ? err.stack ?? err.message : String(err)}\n`);
      process.exit(1);
    },
  );
}
