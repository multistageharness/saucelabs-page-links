/**
 * Verification — proves that a run folder is self-consistent and that the human
 * report says nothing the structured records do not:
 *
 *   1. every evidence ref of every conclusion resolves to an existing record/file
 *   2. every [C-…] id rendered in report.md exists in run.json#conclusions, and
 *      every conclusion is rendered at least once
 *   3. every visited page has its pages/<pageId>.jsonl; link ids match the page/index
 *   4. every recorded screenshot exists with the recorded dimensions and size
 *   5. nodes.jsonl / edges.jsonl agree with graph.json and the stats in run.json
 *
 * Output: verification.json ({ ok, checks[], issues[] }). Never throws on a bad run;
 * only on an unreadable run folder.
 */

import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import type { CrawlResult } from './crawler.ts';
import type { GraphEdge, GraphJson, GraphNode } from './graph.ts';
import { parseJsonl, pngDimensions, type LinkRecord } from './output.ts';
import { CONCLUSION_ID_RE } from './report.ts';

export interface VerificationIssue {
  /** Which check produced it. */
  check: string;
  /** Exact location: file and, when known, line/record id. */
  location: string;
  message: string;
}

export interface VerificationResult {
  ok: boolean;
  runId: string;
  verifiedAt: string;
  checks: { id: string; ok: boolean; detail: string }[];
  issues: VerificationIssue[];
}

export function verifyRun(runDir: string, now = new Date()): VerificationResult {
  const file = (rel: string) => path.join(runDir, rel);
  const run = JSON.parse(readFileSync(file('run.json'), 'utf8')) as CrawlResult;
  const nodes = parseJsonl<GraphNode>(readFileSync(file('nodes.jsonl'), 'utf8'));
  const edges = parseJsonl<GraphEdge>(readFileSync(file('edges.jsonl'), 'utf8'));
  const graph = JSON.parse(readFileSync(file('graph.json'), 'utf8')) as GraphJson;
  const report = existsSync(file('report.md')) ? readFileSync(file('report.md'), 'utf8') : '';
  const issues: VerificationIssue[] = [];
  const checks: VerificationResult['checks'] = [];
  const nodeIds = new Set(nodes.map((n) => n.pageId));
  const edgeIds = new Set(edges.map((e) => e.edgeId));
  const errorIds = new Set(run.errors.map((e) => e.errorId));

  // 1. evidence refs resolve
  let refs = 0;
  for (const c of run.conclusions ?? []) {
    if (!c.evidence?.length) issues.push({ check: 'evidence', location: `run.json#conclusions[${c.id}]`, message: 'conclusion has no evidence' });
    for (const ref of c.evidence ?? []) {
      refs += 1;
      const [kind, ...rest] = ref.split(':');
      const id = rest.join(':');
      const where = `run.json#conclusions[${c.id}].evidence "${ref}"`;
      switch (kind) {
        case 'node':
          if (!nodeIds.has(id)) issues.push({ check: 'evidence', location: where, message: `no node ${id} in nodes.jsonl` });
          break;
        case 'edge':
          if (!edgeIds.has(id)) issues.push({ check: 'evidence', location: where, message: `no edge ${id} in edges.jsonl` });
          break;
        case 'error':
          if (!errorIds.has(id)) issues.push({ check: 'evidence', location: where, message: `no error ${id} in run.json#errors` });
          break;
        case 'job':
          if (run.job?.jobId !== id) issues.push({ check: 'evidence', location: where, message: `run.json#job.jobId is ${run.job?.jobId ?? 'absent'}` });
          break;
        case 'screenshot':
          if (!existsSync(file(`screenshots/${id}.png`))) issues.push({ check: 'evidence', location: where, message: `screenshots/${id}.png missing` });
          break;
        case 'link': {
          const [pageId, idx] = id.split('#');
          const pf = file(`pages/${pageId}.jsonl`);
          if (!existsSync(pf)) issues.push({ check: 'evidence', location: where, message: `pages/${pageId}.jsonl missing` });
          else if (!parseJsonl<LinkRecord>(readFileSync(pf, 'utf8')).some((l) => l.index === Number(idx))) issues.push({ check: 'evidence', location: where, message: `no link index ${idx} in pages/${pageId}.jsonl` });
          break;
        }
        case 'file':
          if (!existsSync(file(id))) issues.push({ check: 'evidence', location: where, message: `${id} missing` });
          break;
        default:
          issues.push({ check: 'evidence', location: where, message: `unknown ref kind "${kind}"` });
      }
    }
  }
  checks.push({ id: 'evidence-refs-resolve', ok: !issues.some((i) => i.check === 'evidence'), detail: `${refs} refs over ${run.conclusions?.length ?? 0} conclusions` });

  // 2. report ↔ conclusions
  const conclusionIds = new Set((run.conclusions ?? []).map((c) => c.id));
  const rendered = new Set<string>();
  const reportLines = report.split('\n');
  reportLines.forEach((line, i) => {
    for (const m of line.matchAll(CONCLUSION_ID_RE)) {
      rendered.add(m[1]!);
      if (!conclusionIds.has(m[1]!)) issues.push({ check: 'report', location: `report.md:${i + 1}`, message: `renders [${m[1]}] which is not in run.json#conclusions` });
    }
  });
  for (const id of conclusionIds) {
    if (!rendered.has(id)) issues.push({ check: 'report', location: 'report.md', message: `conclusion ${id} is never rendered` });
  }
  if (!report) issues.push({ check: 'report', location: 'report.md', message: 'report.md missing' });
  checks.push({ id: 'report-maps-to-conclusions', ok: !issues.some((i) => i.check === 'report'), detail: `${rendered.size} ids rendered, ${conclusionIds.size} conclusions` });

  // 3. page files + link ids
  let links = 0;
  for (const n of nodes.filter((x) => x.status !== 'frontier')) {
    const pf = file(`pages/${n.pageId}.jsonl`);
    if (!existsSync(pf)) {
      issues.push({ check: 'pages', location: `pages/${n.pageId}.jsonl`, message: `missing for ${n.status} node ${n.pageId}` });
      continue;
    }
    const recs = parseJsonl<LinkRecord>(readFileSync(pf, 'utf8'));
    links += recs.length;
    if (n.status === 'visited' && recs.length !== (n.linkCount ?? 0)) issues.push({ check: 'pages', location: `nodes.jsonl node ${n.pageId}`, message: `linkCount ${n.linkCount} but ${recs.length} records in pages/${n.pageId}.jsonl` });
    recs.forEach((r, i) => {
      if (r.linkId !== `${n.pageId}#${r.index}` || r.index !== i) issues.push({ check: 'pages', location: `pages/${n.pageId}.jsonl:${i + 1}`, message: `linkId ${r.linkId} does not match page/index` });
    });
  }
  if (links !== run.linksCaptured) issues.push({ check: 'pages', location: 'run.json#linksCaptured', message: `${run.linksCaptured} but pages/*.jsonl hold ${links}` });
  checks.push({ id: 'page-files-consistent', ok: !issues.some((i) => i.check === 'pages'), detail: `${links} link records` });

  // 4. screenshots
  let shots = 0;
  for (const n of nodes) {
    if (!n.screenshot) continue;
    shots += 1;
    const sf = file(n.screenshot.path);
    const where = `nodes.jsonl node ${n.pageId} screenshot`;
    if (!existsSync(sf)) {
      issues.push({ check: 'screenshots', location: where, message: `${n.screenshot.path} missing` });
      continue;
    }
    const buf = readFileSync(sf);
    const dims = pngDimensions(buf);
    if (!dims) issues.push({ check: 'screenshots', location: n.screenshot.path, message: 'not a PNG' });
    else if (dims.width !== n.screenshot.width || dims.height !== n.screenshot.height) issues.push({ check: 'screenshots', location: where, message: `recorded ${n.screenshot.width}×${n.screenshot.height}, file is ${dims.width}×${dims.height}` });
    if (statSync(sf).size !== n.screenshot.bytes) issues.push({ check: 'screenshots', location: where, message: `recorded ${n.screenshot.bytes} bytes, file is ${statSync(sf).size}` });
  }
  const orphans = existsSync(file('screenshots')) ? readdirSync(file('screenshots')).filter((f) => f.endsWith('.png') && !nodes.some((n) => n.screenshot?.path === `screenshots/${f}`)) : [];
  for (const o of orphans) issues.push({ check: 'screenshots', location: `screenshots/${o}`, message: 'file not referenced by any node' });
  if (shots !== run.screenshots) issues.push({ check: 'screenshots', location: 'run.json#screenshots', message: `${run.screenshots} but ${shots} nodes carry one` });
  checks.push({ id: 'screenshots-match-records', ok: !issues.some((i) => i.check === 'screenshots'), detail: `${shots} screenshots` });

  // 5. graph/stats consistency
  const sameIds = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
  if (!sameIds(nodes.map((n) => n.pageId).sort(), graph.nodes.map((n) => n.pageId).sort())) issues.push({ check: 'graph', location: 'graph.json#nodes', message: 'node ids differ from nodes.jsonl' });
  if (!sameIds(edges.map((e) => e.edgeId).sort(), graph.edges.map((e) => e.edgeId).sort())) issues.push({ check: 'graph', location: 'graph.json#edges', message: 'edge ids differ from edges.jsonl' });
  const recomputed = {
    nodes: nodes.length,
    visited: nodes.filter((n) => n.status === 'visited').length,
    errors: nodes.filter((n) => n.status === 'error').length,
    frontier: nodes.filter((n) => n.status === 'frontier').length,
    leaves: nodes.filter((n) => n.leaf).length,
    edges: edges.length,
    maxDepthReached: nodes.filter((n) => n.status !== 'frontier').reduce((m, n) => Math.max(m, n.depth), 0),
  };
  for (const [k, v] of Object.entries(recomputed)) {
    if ((run.stats as unknown as Record<string, number>)[k] !== v) issues.push({ check: 'graph', location: `run.json#stats.${k}`, message: `${(run.stats as unknown as Record<string, number>)[k]} but nodes/edges give ${v}` });
  }
  if (run.errors.length !== recomputed.errors) issues.push({ check: 'graph', location: 'run.json#errors', message: `${run.errors.length} errors but ${recomputed.errors} error nodes` });
  for (const e of edges) {
    if (!nodeIds.has(e.from) || !nodeIds.has(e.to)) issues.push({ check: 'graph', location: `edges.jsonl edge ${e.edgeId}`, message: 'endpoint not in nodes.jsonl' });
  }
  checks.push({ id: 'graph-and-stats-consistent', ok: !issues.some((i) => i.check === 'graph'), detail: `${nodes.length} nodes, ${edges.length} edges` });

  const result: VerificationResult = { ok: issues.length === 0, runId: run.runId, verifiedAt: now.toISOString(), checks, issues };
  writeFileSync(file('verification.json'), JSON.stringify(result, null, 2) + '\n');
  return result;
}

export function formatVerification(v: VerificationResult): string {
  const lines = [`verify   ${v.ok ? 'OK' : 'FAILED'}: ${v.checks.map((c) => `${c.id}=${c.ok ? 'ok' : 'FAIL'}`).join(', ')}`];
  for (const i of v.issues.slice(0, 20)) lines.push(`         ${i.location}: ${i.message}`);
  if (v.issues.length > 20) lines.push(`         … ${v.issues.length - 20} more in verification.json`);
  return lines.join('\n');
}
