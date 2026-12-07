/**
 * Human-readable report, rendered strictly from the structured records
 * (run.json conclusions + nodes + edges). Every conclusion is printed with its
 * id in brackets so `verify.ts` can prove the report says nothing the records do not.
 */

import type { CrawlResult } from './crawler.ts';
import type { GraphEdge, GraphNode } from './graph.ts';

export const CONCLUSION_ID_RE = /\[(C-[A-Za-z0-9_.-]+)\]/g;

export function renderReport(run: CrawlResult, nodes: GraphNode[], edges: GraphEdge[]): string {
  const byId = new Map(nodes.map((n) => [n.pageId, n]));
  const c = (id: string) => run.conclusions.find((x) => x.id === id);
  const verdict = c('C-verdict');
  const lines: string[] = [];

  lines.push(`# Crawl report — ${run.startUrl}`, '');
  lines.push(`Generated from \`run.json\` (schema v${run.schemaVersion}), \`nodes.jsonl\` and \`edges.jsonl\` of run \`${run.runId}\`. ` +
    'Every statement below carries the id of the conclusion in `run.json#conclusions` it is rendered from; ' +
    '`verification.json` records whether that mapping held.', '');

  lines.push(`## Verdict`, '');
  lines.push(`**${run.passed ? 'PASSED' : 'FAILED'}** — ${verdict?.statement ?? ''} [${verdict?.id ?? 'C-verdict'}]`, '');
  lines.push('| Setting | Value |', '|---|---|');
  lines.push(`| Start URL | ${run.startUrl} (\`${run.rootPageId}\`) |`);
  lines.push(`| Depth / page cap / scope | ${run.maxDepth} / ${run.maxPages} / ${run.scope} |`);
  lines.push(`| Loader | ${run.loader} |`);
  lines.push(`| Started / duration | ${run.startedAt} / ${run.durationMs} ms |`, '');

  lines.push('## Conclusions', '');
  lines.push('| Id | Kind | Statement | Evidence |', '|---|---|---|---|');
  for (const k of run.conclusions) {
    const ev = k.evidence.length <= 4 ? k.evidence.map((e) => `\`${e}\``).join(', ') : `${k.evidence.length} refs (${k.evidence.slice(0, 2).map((e) => `\`${e}\``).join(', ')}, …)`;
    lines.push(`| [${k.id}] | ${k.kind} | ${escapeCell(k.statement)} | ${escapeCell(ev)} |`);
  }
  lines.push('');

  lines.push('## Pages', '');
  lines.push('| Page id | Depth | Status | Title | Links | Out / In | Leaf | Screenshot |', '|---|---|---|---|---|---|---|---|');
  const order = [...nodes].sort((a, b) => a.depth - b.depth || (a.status === 'frontier' ? 1 : 0) - (b.status === 'frontier' ? 1 : 0));
  for (const n of order) {
    if (n.status === 'frontier') continue;
    const leaf = n.leaf ? (n.status === 'visited' ? `yes [C-leaf-${n.pageId}]` : 'yes') : 'no';
    const shot = n.screenshot ? `${n.screenshot.width}×${n.screenshot.height} ${n.screenshot.method}${n.screenshot.truncated ? ' (cut)' : ''}` : '—';
    lines.push(`| \`${n.pageId}\` | ${n.depth} | ${n.status}${n.status === 'error' ? ` [C-error-${n.pageId}]` : ''} | ${escapeCell(n.title ?? '')} | ${n.linkCount ?? 0} | ${n.outDegree} / ${n.inDegree} | ${leaf} | ${shot} |`);
  }
  lines.push('', `URLs: ${order.filter((n) => n.status !== 'frontier').map((n) => `\`${n.pageId}\` ${n.url}`).join('; ')}`, '');

  if (run.errors.length) {
    lines.push('## Errors', '');
    for (const e of run.errors) lines.push(`- [C-error-${e.pageId}] \`${e.errorId}\` ${e.url}: ${e.error}`);
    lines.push('');
  }

  const frontier = nodes.filter((n) => n.status === 'frontier');
  if (frontier.length) {
    lines.push('## Frontier (discovered, not loaded)', '');
    for (const reason of ['max-depth', 'max-pages'] as const) {
      const group = frontier.filter((n) => n.skippedReason === reason);
      if (!group.length) continue;
      lines.push(`- [C-frontier-${reason}] ${group.length} page(s), reason \`${reason}\`: ${group.slice(0, 10).map((n) => `\`${n.pageId}\``).join(', ')}${group.length > 10 ? ', …' : ''}`);
    }
    lines.push('');
  }

  lines.push('## Edges', '');
  lines.push(`${edges.length} in-scope edge(s); first 25 shown, all in \`edges.jsonl\`.`, '');
  lines.push('| Edge id | From | To | Anchor text | Count |', '|---|---|---|---|---|');
  for (const e of edges.slice(0, 25)) {
    lines.push(`| \`${e.edgeId}\` | ${byId.get(e.from)?.url ?? e.from} | ${byId.get(e.to)?.url ?? e.to} | ${escapeCell(e.text)} | ${e.count} |`);
  }
  lines.push('');

  if (run.job?.jobUrl) {
    lines.push('## Sauce Labs job', '');
    lines.push(`- [C-sauce-job] ${run.job.jobUrl} — status ${run.job.jobStatus ?? 'unknown'}, passed ${String(run.job.jobPassed ?? 'unknown')}`, '');
  }

  lines.push('## Files', '');
  lines.push('| Record kind | Location | Id / ref |', '|---|---|---|');
  for (const [kind, spec] of Object.entries(run.artifacts) as [string, Record<string, unknown>][]) {
    const loc = (spec.file ?? spec.filePattern ?? spec.in) as string;
    const ref = (spec.ref as string | undefined) ?? (spec.derivedFrom ? `derived from ${(spec.derivedFrom as string[]).join(', ')}` : '');
    lines.push(`| ${kind} | \`${loc}\` | ${ref ? `\`${ref}\`` : ''} |`);
  }
  lines.push('');
  return lines.join('\n');
}

function escapeCell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}
