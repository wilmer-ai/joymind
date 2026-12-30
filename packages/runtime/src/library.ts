import { resolve } from 'node:path';
import {
  librarySchema,
  memorySchema,
  templateSchema,
  templateParameters,
  templateTools,
  templateSourceSchema,
  agentDefinitionSchema,
  type TaskTemplate,
  type Library,
} from '@joymind/core';
import type { JoymindRuntimeContext } from './index.js';

export function library(ctx: JoymindRuntimeContext, request: unknown): Library {
  const input = librarySchema.parse(request);
  const root = resolve(input.root);
  const { store, runtime } = ctx;
  if (input.action === 'memory') {
    const m = input.value;
    if (m && runtime.protectText(m.text) !== m.text) throw Error('Do not store credentials');
    store.saveLibrary(
      'memory',
      root,
      'notes',
      input.revision,
      m ? JSON.stringify(m) : null,
      m ? Date.now() + m.days * 86400000 : null,
    );
  } else if (input.action === 'template') {
    const value = input.value;
    if (value) {
      if (
        value.name !== input.name ||
        [value.name, value.goal, value.criteria ?? ''].some((text) => runtime.protectText(text) !== text)
      )
        throw Error('Invalid name or credential in template');
      templateParameters(value);
    }
    store.saveLibrary('template', root, input.name, input.revision, value ? JSON.stringify(value) : null);
  }
  const notes = store.library('memory', root)[0];
  return {
    ...(notes
      ? { memory: { ...memorySchema.parse(JSON.parse(notes.content)), revision: notes.revision, expires: notes.expires! } }
      : {}),
    templates: store.library('template', root).map((row) => {
      const template = templateSchema.parse(JSON.parse(row.content));
      templateParameters(template);
      return { ...template, revision: row.revision };
    }),
    extensions: ctx.extensions.list(),
  };
}

export function currentNotes(ctx: JoymindRuntimeContext, workspace: string, expected: string) {
  const note = ctx.store.library('memory', resolve(workspace))[0];
  if (!note || note.revision !== expected) throw Error('Workspace memory changed or expired');
  const m = memorySchema.parse(JSON.parse(note.content));
  if (!m.enabled) throw Error('Workspace memory disabled');
  return m.text;
}

// Read the frozen definition from the owner, never copy the transcript or references.
export async function templateFromRun(ctx: JoymindRuntimeContext, request: unknown): Promise<TaskTemplate> {
  const { root, runId } = templateSourceSchema.parse(request);
  const run = await ctx.store.getRun(runId);
  if (
    run.status !== 'completed' ||
    run.mode !== 'single' ||
    run.parentRunId ||
    (await ctx.store.getWorkspace(run.workspaceId)).rootPath !== resolve(root)
  )
    throw Error('Select a completed task in this workspace');
  const event = (await ctx.store.listEvents(runId, 0, 3)).find((e) => e.type === 'run.started');
  if (!event) throw Error('Missing run definition');
  const payload = event.payload as { agent: unknown; criteria?: string; pattern?: { goal: string; criteria: string } };
  const agent = agentDefinitionSchema.parse(payload.agent);
  const id = agent.metadata.id;
  if (
    id !== run.agentDefinitionId ||
    !['coding-assistant', 'reviewer', 'planner'].includes(id) ||
    agent.spec.model.provider.startsWith('ext.')
  )
    throw Error('Only built-in tasks can be reused');
  const tools = templateTools(id).filter((name) => agent.spec.tools.allow.includes(name));
  const split = payload.criteria === undefined ? /^(.*)\n(?:Acceptance · |验收条件 )([^\n]+)$/s.exec(run.goal) : null;
  const goal = payload.pattern?.goal ?? split?.[1] ?? run.goal;
  const criteria = payload.pattern?.criteria ?? payload.criteria ?? split?.[2] ?? '';
  if ([run.goal, payload.criteria ?? '', goal, criteria].some((s) => ctx.runtime.protectText(s) !== s || /\[redacted\]/i.test(s)))
    throw Error('Cannot reuse a redacted task');
  return templateSchema.parse({ name: run.id, goal, criteria, tools, agent: id, budget: run.budget, permissionMode: 'ask' });
}
