import { writeFile } from 'node:fs/promises';
import { diagnosticSchema, type DiagnosticInput } from '@joymind/core';
import type { JoymindRuntimeContext } from './index.js';

// Project known fields instead of serializing arbitrary event payloads.
// Selected text artifacts contribute line and error statistics only.
export async function diagnostic(ctx: JoymindRuntimeContext, request: DiagnosticInput) {
  const { store } = ctx;
  const { id, events, artifacts } = diagnosticSchema.parse(request);
  const run = await store.getRun(id);
  const outputs = [...new Set(artifacts)].map((key) => {
    const { artifact, text } = store.readOutput(key);
    if (artifact.runId !== id || artifact.kind.startsWith('output/checkpoint/')) throw Error('Unavailable artifact');
    const lines = text.split(/\r?\n/);
    return {
      id: key,
      bytes: Buffer.byteLength(text),
      lines: lines.length,
      errors: lines.filter((l) => /\b(error|failed|fatal)\b/i.test(l)).length,
      warnings: lines.filter((l) => /\bwarn(ing)?\b/i.test(l)).length,
      redacted: true,
    };
  });
  const timeline = [];
  const known = /^(?:run|tool|model|message|input|tools|workspace|approval|artifact|budget|permission)\.[a-z._]{1,60}$/;
  if (events) {
    const page = store.tail(id, Number.MAX_SAFE_INTEGER, 2000);
    for (const e of page)
      timeline.push({
        seq: e.seq,
        type: known.test(e.type) && ctx.runtime.protectText(e.type) === e.type ? e.type : 'other',
        time: new Date(e.occurredAt).toISOString(),
      });
  }
  const { requests, retries, failures, approvals, modelMs, toolMs, usage } = await ctx.runtime.report(id);
  return {
    format: 'joymind.diagnostics/v1',
    id,
    status: run.status,
    usage,
    requests,
    retries,
    failures,
    approvals,
    modelMs,
    toolMs,
    truncated: events && (timeline[0]?.seq ?? 1) > 1,
    timeline,
    artifacts: outputs,
  };
}
export async function exportDiagnostic(ctx: JoymindRuntimeContext, request: DiagnosticInput, file: string) {
  const data = JSON.stringify(await diagnostic(ctx, request), null, 2) + '\n';
  await writeFile(file, data, { flag: 'wx', mode: 0o600 });
  return { bytes: Buffer.byteLength(data) };
}
