import { resolve } from 'node:path';
import { librarySchema, memorySchema, templateSchema, parameters, type Library } from '@joymind/core';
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
      if (value.name !== input.name || runtime.protectText(value.name + '\n' + value.goal) !== value.name + '\n' + value.goal)
        throw Error('Invalid name or credential in template');
      parameters(value.goal);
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
      parameters(template.goal);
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
