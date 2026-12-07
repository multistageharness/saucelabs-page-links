/**
 * The crawl loop — breadth-first over pages, bounded by depth and a page cap.
 *
 *   depth 0: the start page is loaded and all its links are captured to pages/<id>.jsonl
 *   depth d: every in-scope page first seen at depth d-1 is loaded and captured
 *   …until depth == maxDepth: those pages are still loaded (their links are captured)
 *   but the pages they link to are only recorded as `frontier` nodes, not loaded.
 *
 * A page is a `leaf` when the crawl stopped expanding there: it had no in-scope links,
 * every in-scope link pointed at an already-known page, or it sits at the depth limit.
 */

import type { PageSnapshot } from './extract.ts';
import { buildConclusions, type Conclusion } from './conclusions.ts';
import { LinkGraph, type GraphNode, type ScreenshotInfo } from './graph.ts';
import { renderReport } from './report.ts';
import type { PageLoader } from './loaders/types.ts';
import type { LinkRecord, OutputWriter } from './output.ts';
import { isHttpUrl, isInScope, normalizeUrl, pageIdFor, type CrawlScope } from './url.ts';

export interface CrawlOptions {
  startUrl: string;
  /** Link hops from the start page. 0 loads only the start page. */
  maxDepth: number;
  /** Maximum number of pages to load (start page included). */
  maxPages: number;
  scope: CrawlScope;
  /** Run identifier written into run.json (default: derived from host + time). */
  runId?: string;
  /** Progress callback (one line per event). */
  log?: (message: string) => void;
  /** Injectable clock for deterministic tests. */
  now?: () => Date;
}

/** Format version of run.json and the JSONL files. Bump when a field changes meaning. */
export const RUN_SCHEMA_VERSION = 1;

export interface CrawlResult {
  schemaVersion: number;
  runId: string;
  startUrl: string;
  rootPageId: string;
  maxDepth: number;
  maxPages: number;
  scope: CrawlScope;
  loader: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  pagesLoaded: number;
  pagesFailed: number;
  linksCaptured: number;
  screenshots: number;
  /** Pages discovered in scope but not loaded because of the depth limit. */
  frontierByDepth: number;
  /** Pages discovered in scope but not loaded because maxPages was hit. */
  frontierByCap: number;
  stats: ReturnType<LinkGraph['stats']>;
  /** True when the start page loaded and no page failed. */
  passed: boolean;
  errors: { errorId: string; pageId: string; url: string; error: string }[];
  job?: { jobId?: string; jobUrl?: string; jobStatus?: string; jobPassed?: boolean | null };
  output: OutputWriter['paths'];
  /**
   * Canonical conclusions, each linked by stable ids to the records that support it.
   * report.md is rendered from these; nothing in the report exists only in prose.
   */
  conclusions: Conclusion[];
  /** Where each kind of record lives and how its ids are formed. */
  artifacts: ArtifactIndex;
}

export interface ArtifactIndex {
  run: { file: 'run.json' };
  nodes: { file: 'nodes.jsonl'; idField: 'pageId'; ref: 'node:<pageId>' };
  edges: { file: 'edges.jsonl'; idField: 'edgeId'; ref: 'edge:<from>-><to>' };
  links: { dir: 'pages'; filePattern: 'pages/<pageId>.jsonl'; idField: 'linkId'; ref: 'link:<pageId>#<index>' };
  screenshots: { dir: 'screenshots'; filePattern: 'screenshots/<pageId>.png'; ref: 'screenshot:<pageId>' };
  errors: { in: 'run.json#errors'; idField: 'errorId'; ref: 'error:E-<pageId>' };
  job: { in: 'run.json#job'; ref: 'job:<jobId>' };
  graph: { file: 'graph.json'; derivedFrom: ['nodes.jsonl', 'edges.jsonl'] };
  dot: { file: 'graph.dot'; derivedFrom: ['graph.json'] };
  report: { file: 'report.md'; derivedFrom: ['run.json', 'nodes.jsonl', 'edges.jsonl'] };
  verification: { file: 'verification.json'; derivedFrom: ['report.md', 'run.json', 'nodes.jsonl', 'edges.jsonl', 'pages', 'screenshots'] };
}

export const ARTIFACT_INDEX: ArtifactIndex = {
  run: { file: 'run.json' },
  nodes: { file: 'nodes.jsonl', idField: 'pageId', ref: 'node:<pageId>' },
  edges: { file: 'edges.jsonl', idField: 'edgeId', ref: 'edge:<from>-><to>' },
  links: { dir: 'pages', filePattern: 'pages/<pageId>.jsonl', idField: 'linkId', ref: 'link:<pageId>#<index>' },
  screenshots: { dir: 'screenshots', filePattern: 'screenshots/<pageId>.png', ref: 'screenshot:<pageId>' },
  errors: { in: 'run.json#errors', idField: 'errorId', ref: 'error:E-<pageId>' },
  job: { in: 'run.json#job', ref: 'job:<jobId>' },
  graph: { file: 'graph.json', derivedFrom: ['nodes.jsonl', 'edges.jsonl'] },
  dot: { file: 'graph.dot', derivedFrom: ['graph.json'] },
  report: { file: 'report.md', derivedFrom: ['run.json', 'nodes.jsonl', 'edges.jsonl'] },
  verification: { file: 'verification.json', derivedFrom: ['report.md', 'run.json', 'nodes.jsonl', 'edges.jsonl', 'pages', 'screenshots'] },
};

interface QueueItem {
  pageId: string;
  url: string;
  depth: number;
  discoveredBy?: string;
}

export function defaultRunId(startUrl: string, now = new Date()): string {
  const host = (normalizeUrl(startUrl)?.hostname ?? 'site').replace(/[^a-z0-9.-]/gi, '_');
  return `${host}-${now.toISOString().replace(/[:.]/g, '-')}`;
}

export function validateCrawlOptions(opts: CrawlOptions): URL {
  const root = normalizeUrl(opts.startUrl);
  if (!root || !isHttpUrl(root)) throw new Error(`startUrl must be an absolute http(s) URL, got "${opts.startUrl}"`);
  if (!Number.isInteger(opts.maxDepth) || opts.maxDepth < 0) throw new Error(`maxDepth must be an integer >= 0, got ${opts.maxDepth}`);
  if (!Number.isInteger(opts.maxPages) || opts.maxPages < 1) throw new Error(`maxPages must be an integer >= 1, got ${opts.maxPages}`);
  return root;
}

/**
 * Run a crawl. The loader is opened once, used for every page, and closed with the verdict.
 * Output is written as the crawl progresses; `graph.json`, `graph.dot` and `run.json` last.
 */
export async function crawl(opts: CrawlOptions, loader: PageLoader, writer: OutputWriter): Promise<CrawlResult> {
  const now = opts.now ?? (() => new Date());
  const log = opts.log ?? (() => {});
  const root = validateCrawlOptions(opts);
  const started = now();
  const runId = opts.runId ?? defaultRunId(opts.startUrl, started);
  const rootPageId = pageIdFor(root);
  const graph = new LinkGraph(rootPageId);
  const errors: CrawlResult['errors'] = [];
  let linksCaptured = 0;
  let pagesLoaded = 0;
  let screenshots = 0;

  const queue: QueueItem[] = [{ pageId: rootPageId, url: root.href, depth: 0 }];
  graph.addNode({ pageId: rootPageId, url: root.href, depth: 0, status: 'frontier' });

  const finishNode = (node: GraphNode) => {
    writer.appendNode(node);
  };

  await loader.open?.();
  let capHit = false;
  try {
    while (queue.length) {
      const item = queue.shift()!;
      if (pagesLoaded >= opts.maxPages) {
        capHit = true;
        graph.update(item.pageId, { skippedReason: 'max-pages' });
        continue;
      }
      log(`[${pagesLoaded + 1}/${opts.maxPages}] depth ${item.depth} GET ${item.url}`);
      const t0 = Date.now();
      let snapshot: PageSnapshot;
      try {
        snapshot = await loader.load(item.url);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        pagesLoaded += 1;
        errors.push({ errorId: `E-${item.pageId}`, pageId: item.pageId, url: item.url, error: message });
        const node = graph.update(item.pageId, {
          status: 'error',
          error: message,
          leaf: true,
          leafReason: 'no-links',
          loadMs: Date.now() - t0,
        });
        writer.writePageLinks(item.pageId, []);
        finishNode(node);
        log(`    ✗ ${message}`);
        continue;
      }
      pagesLoaded += 1;

      const records = toLinkRecords(item, snapshot, root, opts.scope, graph, now());
      linksCaptured += records.length;
      writer.writePageLinks(item.pageId, records);
      let screenshot: ScreenshotInfo | undefined;
      if (snapshot.screenshot && snapshot.screenshot.length) {
        screenshot = writer.writeScreenshot(item.pageId, snapshot.screenshot, snapshot.screenshotMethod ?? 'viewport');
        screenshots += 1;
      }

      let newPages = 0;
      let inScopeLinks = 0;
      for (const rec of records) {
        if (!rec.inScope || !rec.targetPageId || !rec.normalizedUrl || rec.selfLink) continue;
        inScopeLinks += 1;
        if (!graph.has(rec.targetPageId)) {
          newPages += 1;
          graph.addNode({
            pageId: rec.targetPageId,
            url: rec.normalizedUrl,
            depth: item.depth + 1,
            status: 'frontier',
            discoveredBy: item.pageId,
            skippedReason: item.depth + 1 > opts.maxDepth ? 'max-depth' : undefined,
          });
          if (item.depth < opts.maxDepth) {
            queue.push({ pageId: rec.targetPageId, url: rec.normalizedUrl, depth: item.depth + 1, discoveredBy: item.pageId });
          }
        }
        graph.addEdge(item.pageId, rec.targetPageId, rec.text);
      }
      for (const edge of graph.outEdges(item.pageId)) writer.appendEdge(edge);

      const atLimit = item.depth >= opts.maxDepth;
      const leaf = inScopeLinks === 0 || newPages === 0 || atLimit;
      const node = graph.update(item.pageId, {
        status: 'visited',
        title: snapshot.title,
        finalUrl: snapshot.finalUrl !== item.url ? snapshot.finalUrl : undefined,
        linkCount: records.length,
        leaf,
        leafReason: !leaf ? undefined : inScopeLinks === 0 ? 'no-links' : atLimit ? 'max-depth' : 'no-new-links',
        loadMs: Date.now() - t0,
        screenshot,
      });
      finishNode(node);
      log(`    ✓ "${snapshot.title}" ${records.length} links, ${inScopeLinks} in scope, ${newPages} new${leaf ? ` (leaf: ${node.leafReason})` : ''}`);
    }
  } finally {
    // Frontier nodes (never loaded) are written last so nodes.jsonl lists visited pages first.
    for (const node of graph.nodes()) {
      if (node.status === 'frontier') {
        if (capHit && !node.skippedReason) node.skippedReason = 'max-pages';
        finishNode(node);
      }
    }
  }

  const rootNode = graph.get(rootPageId)!;
  const passed = rootNode.status === 'visited' && errors.length === 0;
  const stats = graph.stats();
  const summary = `${stats.visited} pages, ${linksCaptured} links, ${stats.edges} edges, ${errors.length} errors`;
  let job: CrawlResult['job'];
  try {
    const info = await loader.close?.({ passed, summary });
    if (info) job = info;
  } catch (err) {
    log(`loader close failed: ${err instanceof Error ? err.message : String(err)}`);
  }

  const finished = now();
  const base = {
    schemaVersion: RUN_SCHEMA_VERSION,
    runId,
    startUrl: root.href,
    rootPageId,
    maxDepth: opts.maxDepth,
    maxPages: opts.maxPages,
    scope: opts.scope,
    loader: loader.name,
    startedAt: started.toISOString(),
    finishedAt: finished.toISOString(),
    durationMs: finished.getTime() - started.getTime(),
    pagesLoaded,
    pagesFailed: errors.length,
    linksCaptured,
    screenshots,
    frontierByDepth: graph.nodes().filter((n) => n.status === 'frontier' && n.skippedReason === 'max-depth').length,
    frontierByCap: graph.nodes().filter((n) => n.status === 'frontier' && n.skippedReason === 'max-pages').length,
    stats,
    passed,
    errors,
    ...(job ? { job } : {}),
    output: writer.paths,
  };
  const result: CrawlResult = { ...base, conclusions: buildConclusions(base, graph), artifacts: ARTIFACT_INDEX };
  writer.writeGraph(graph);
  writer.writeRun(result);
  // Human artifact last, rendered only from the structured records above.
  writer.writeReport(renderReport(result, graph.nodes(), graph.edges()));
  return result;
}

function toLinkRecords(item: QueueItem, snapshot: PageSnapshot, root: URL, scope: CrawlScope, graph: LinkGraph, at: Date): LinkRecord[] {
  const seenHere = new Set<string>();
  return snapshot.links.map((link, index) => {
    const normalized = normalizeUrl(link.href, snapshot.finalUrl || item.url);
    const crawlable = normalized !== null && isHttpUrl(normalized);
    const targetPageId = crawlable ? pageIdFor(normalized!) : null;
    const inScope = crawlable && isInScope(normalized!, root, scope);
    const newPage = targetPageId !== null && inScope && !graph.has(targetPageId) && !seenHere.has(targetPageId);
    if (targetPageId) seenHere.add(targetPageId);
    const rec: LinkRecord = {
      linkId: `${item.pageId}#${index}`,
      pageId: item.pageId,
      pageUrl: item.url,
      pageDepth: item.depth,
      index,
      href: link.href,
      normalizedUrl: normalized?.href ?? null,
      targetPageId,
      text: link.text,
      crawlable,
      inScope,
      newPage,
      selfLink: targetPageId === item.pageId,
      discoveredAt: at.toISOString(),
    };
    if (link.rel) rec.rel = link.rel;
    if (link.target) rec.target = link.target;
    return rec;
  });
}
