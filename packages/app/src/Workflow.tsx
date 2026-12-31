import { ChevronDown, Paperclip } from 'lucide-react';
import { useRef, useState } from 'react';
import type { ProjectPreview, RunReview } from '@joymind/core';
import { errorMessage, type JoymindBridge, type StartRunInput } from './bridge';

import { messageCatalog } from './i18n';

type Shared = { zh: boolean; bridge: JoymindBridge };
export type Reference = StartRunInput['reference'] | null;
export type Execution = { id: string; session: string; text: string; scope: string; criteria: string };

export function ProjectFiles({ zh, bridge, root, change }: Shared & { root: string; change: (next: Reference) => void }) {
  const w = messageCatalog[zh ? 'zh-CN' : 'en-US'].workflow;
  const [paths, setPaths] = useState('');
  const [instructions, setInstructions] = useState(false);
  const [preview, setPreview] = useState<ProjectPreview>();
  const [error, setError] = useState('');
  const version = useRef(0);
  const sources = paths
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
  function edit(text: string, enabled: boolean) {
    version.current++;
    setPaths(text);
    setInstructions(enabled);
    setPreview(undefined);
    setError('');
    change(text.trim() || enabled ? null : undefined);
  }
  async function load(folder?: boolean) {
    const seq = ++version.current;
    setError('');
    try {
      if (folder !== undefined) {
        const next = await bridge.projectPick(root, folder);
        if (seq === version.current && next.length) edit([...new Set([...sources, ...next])].join('\n'), instructions);
        return;
      }
      change(null);
      setPreview(undefined);
      const result = await bridge.projectPreview({ workspacePath: root, sources, instructions });
      if (version.current === seq) {
        setPreview(result);
        change({ sources, instructions, digest: result.digest });
      }
    } catch (e) {
      if (seq === version.current) setError(errorMessage(e));
    }
  }
  return (
    <details className="project-files">
      <summary>
        <Paperclip size={15} />
        <span>
          {w.references}
          {preview
            ? ' · ' + preview.files.length + ' / ≈ ' + preview.tokens + ' tokens'
            : sources.length || instructions
              ? ' · ' + w.previewRequired
              : null}
        </span>
        <ChevronDown className="fold-icon" size={13} />
      </summary>
      <div className="workflow-grid">
        <p>{w.referenceHint}</p>
        <div className="workflow-actions">
          {[false, true].map((folder) => (
            <button type="button" className="button secondary" disabled={!root} key={String(folder)} onClick={() => void load(folder)}>
              {folder ? w.chooseDirectory : w.chooseFiles}
            </button>
          ))}
          <button type="button" className="button ghost" onClick={() => edit('', false)}>
            {w.clear}
          </button>
        </div>
        <textarea
          aria-label={w.referencePaths}
          placeholder={w.referencePlaceholder}
          value={paths}
          onChange={(e) => edit(e.target.value, instructions)}
        />
        <label className="workflow-check">
          <input type="checkbox" checked={instructions} onChange={(e) => edit(paths, e.target.checked)} />
          {w.instructions}
        </label>
        <button
          className="button secondary"
          type="button"
          disabled={!root || (!sources.length && !instructions)}
          onClick={() => void load()}
        >
          {w.preview}
        </button>
        {preview && (
          <>
            <span>
              {preview.files.join(' · ')} · {w.skipped} {preview.skipped}
            </span>
            <pre>{preview.content}</pre>
          </>
        )}
        {error && (
          <p className="error-text" role="alert">
            {error}
          </p>
        )}
      </div>
    </details>
  );
}

export function Clarification({
  zh,
  question,
  submit,
  busy,
}: {
  zh: boolean;
  question: string;
  submit: (text: string) => void;
  busy: boolean;
}) {
  const w = messageCatalog[zh ? 'zh-CN' : 'en-US'].workflow;
  const [answer, setAnswer] = useState('');
  return (
    <section className="workflow-grid panel">
      <strong>{question}</strong>
      <textarea aria-label={w.clarification} value={answer} onChange={(e) => setAnswer(e.target.value)} />
      <button className="button primary" disabled={busy || !answer.trim()} onClick={() => submit(answer.trim())}>
        {w.answerContinue}
      </button>
    </section>
  );
}

export function PlanEditor({
  zh,
  proposal,
  submit,
}: {
  zh: boolean;
  proposal: string;
  submit: (text: string, scope: string, criteria: string) => void;
}) {
  const w = messageCatalog[zh ? 'zh-CN' : 'en-US'].workflow;
  const [text, setText] = useState(proposal);
  const [scope, setScope] = useState('');
  const [criteria, setCriteria] = useState('');
  return (
    <section className="workflow-grid panel">
      <strong>{w.reviewPlan}</strong>
      <label>
        {w.planSteps}
        <textarea rows={5} value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      <label>
        {w.scope}
        <input value={scope} onChange={(e) => setScope(e.target.value)} />
      </label>
      <label>
        {w.criteria}
        <input value={criteria} onChange={(e) => setCriteria(e.target.value)} />
      </label>
      <p>{w.planHint}</p>
      <button
        className="button primary"
        disabled={!text.trim() || !scope.trim() || !criteria.trim()}
        onClick={() => submit(text.trim(), scope.trim(), criteria.trim())}
      >
        {w.confirmPlan}
      </button>
    </section>
  );
}

export function reviewText(review: RunReview, zh: boolean, draft: boolean) {
  const w = messageCatalog[zh ? 'zh-CN' : 'en-US'].workflow;
  const section = (title: string, rows: string[]) =>
    (draft ? '## ' : '') + title + '\n' + (rows.length ? rows : [w.none]).map((s) => '- ' + s).join('\n');
  return [
    (draft ? '# ' : '') + review.goal + ' · ' + messageCatalog[zh ? 'zh-CN' : 'en-US'].statuses[review.status],
    section(
      w.changes,
      review.files.map((f) => [f.path, w[f.action], w[f.state], w[f.origin]].join(' · ')),
    ),
    section(
      w.commands,
      review.commands.map((c) => c.command + ' · exit ' + (c.exitCode ?? '?')),
    ),
    section(w.artifacts, review.outputs),
    section(w.followUp, [
      ...review.outstanding,
      ...review.files.filter((f) => f.origin !== 'clean' && f.state === 'ready').map((f) => f.path + w.verifyExisting),
    ]),
    w.externalEffects,
  ].join('\n\n');
}

export function ReviewPanel({ zh, bridge, id }: Shared & { id: string }) {
  const w = messageCatalog[zh ? 'zh-CN' : 'en-US'].workflow;
  const [review, setReview] = useState<RunReview>();
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState('');
  async function refresh(artifactId?: string) {
    setBusy(true);
    setError('');
    setConfirm('');
    setCopied('');
    try {
      setReview(await (artifactId ? bridge.undoFile(id, artifactId) : bridge.review(id)));
    } catch (e) {
      setError(errorMessage(e));
      setReview(undefined);
    } finally {
      setBusy(false);
    }
  }
  async function copy(draft: boolean) {
    try {
      await navigator.clipboard.writeText(reviewText(review!, zh, draft));
      setCopied(w.copied);
    } catch (e) {
      setError(errorMessage(e));
    }
  }
  return (
    <section className="review-panel">
      <button className="button secondary" disabled={busy} onClick={() => void refresh()}>
        {w.review}
      </button>
      {error && (
        <span className="error-text" role="alert">
          {error}
        </span>
      )}
      {review && (
        <div className="workflow-grid panel">
          <strong>{w.filesChanged}</strong>
          <p>{w.undoHint}</p>
          {review.files.map((file) => (
            <details key={file.id} className="file-change">
              <summary>
                {file.path} · {w[file.action]} · {w[file.state]}
              </summary>
              <p>{file.origin === 'prior' ? w.priorChanges : file.origin === 'clean' ? w.matchesHead : w.verifyOrigin}</p>
              {file.diff && <pre>{file.diff}</pre>}
              {file.state === 'conflict' && <p className="error-text">{w.conflictHint}</p>}
              {file.state === 'ready' &&
                (confirm !== file.id ? (
                  <button className="button secondary" disabled={busy} onClick={() => setConfirm(file.id)}>
                    {w.restoreFile}
                  </button>
                ) : (
                  <div className="workflow-actions">
                    <span>{file.action === 'created' ? w.removeNew : w.restoreOriginal}</span>
                    <button className="button danger" disabled={busy} onClick={() => void refresh(file.id)}>
                      {w.confirmRestore}
                    </button>
                    <button className="button ghost" onClick={() => setConfirm('')}>
                      {w.cancel}
                    </button>
                  </div>
                ))}
            </details>
          ))}
          <pre className="review-text">{reviewText(review, zh, false)}</pre>
          <div className="workflow-actions">
            <button className="button secondary" onClick={() => void copy(false)}>
              {w.copySummary}
            </button>
            <button className="button secondary" onClick={() => void copy(true)}>
              {w.copyDraft}
            </button>
            <span role="status">{copied}</span>
            <button
              className="button ghost"
              onClick={() => {
                setReview(undefined);
                setConfirm('');
              }}
            >
              {w.close}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
