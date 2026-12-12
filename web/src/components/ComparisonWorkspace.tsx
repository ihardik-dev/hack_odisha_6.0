import { useState, type FormEvent } from "react";
import { Check, Edit3, GitCompare, RefreshCw, RotateCcw, Upload, X } from "lucide-react";
import {
  ApiError,
  CLAUSE_GROUPS,
  compareNote,
  getDiff,
  getProposedDraft,
  patchDiff,
  type Agreement,
  type Analysis,
  type Comparison,
  type DiffDecision,
  type DiffReviewState,
  type DiffRow,
  type ProposedAgreement,
  type TermKind,
} from "../api";
import { formatMs, SourceEvidenceRail } from "./SourceEvidenceRail";

interface ComparisonWorkspaceProps {
  agreement: Agreement;
  baselineVersion?: number;
  existingNote: Analysis | null;
  comparison: Comparison | null;
  proposedDraft: ProposedAgreement | null;
  onComparisonUpdated: (comparison: Comparison, draft: ProposedAgreement) => void;
  onOpenVersions?: () => void;
}

type DiffViewMode = "diff" | "draft";

const REVIEW_BADGE: Record<DiffReviewState, { label: string; className: string }> = {
  pending: { label: "Pending", className: "pill pill-draft" },
  accepted: { label: "Accepted", className: "pill pill-approved" },
  dismissed: { label: "Dismissed", className: "pill pill-muted" },
  needs_confirmation: { label: "Needs confirmation", className: "pill pill-draft" },
};

const OPERATION_LABEL: Record<string, string> = {
  add: "Added",
  modify: "Modified",
  remove: "Removed",
  unchanged: "Unchanged",
  question: "Question",
  deferred: "Deferred",
  conditional: "Conditional",
  contradiction: "Contradiction",
  ambiguous: "Ambiguous",
  unrelated: "Unrelated",
};

export function ComparisonWorkspace({
  agreement,
  baselineVersion,
  existingNote,
  comparison,
  proposedDraft,
  onComparisonUpdated,
  onOpenVersions,
}: ComparisonWorkspaceProps) {
  const activeBaseVer = baselineVersion ?? agreement.version;
  const [viewMode, setViewMode] = useState<DiffViewMode>("diff");
  const [replacing, setReplacing] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const showUploadForm = replacing || comparison === null;

  const [editingRowId, setEditingRowId] = useState<string | null>(null);
  const [editText, setEditText] = useState("");
  const [editKind, setEditKind] = useState<Exclude<TermKind, "outside">>("included");

  const [highlightedPassages, setHighlightedPassages] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isConflict, setIsConflict] = useState(false);
  const [retryNoteId, setRetryNoteId] = useState<string | null>(null);

  const reusableNote =
    existingNote && existingNote.note_id !== agreement.source.note_id ? existingNote : null;

  function applyFailure(err: unknown, fallback: string) {
    if (err instanceof ApiError) {
      setError(err.message);
      setIsConflict(err.status === 409);
      setRetryNoteId(err.noteId ?? null);
    } else {
      setError(fallback);
      setIsConflict(false);
      setRetryNoteId(null);
    }
  }

  async function syncDraft(comp: Comparison) {
    const draft = await getProposedDraft(agreement.id);
    onComparisonUpdated(comp, draft);
    setReplacing(false);
    setEditingRowId(null);
    setHighlightedPassages([]);
  }

  async function runCompare(input: { file: File } | { note_id: string }) {
    setBusy(true);
    setError(null);
    setIsConflict(false);
    setRetryNoteId(null);
    try {
      const comp = await compareNote(agreement.id, {
        ...input,
        replace_revision: comparison?.revision,
      });
      await syncDraft(comp);
      setFile(null);
    } catch (err) {
      applyFailure(err, "Could not compare this voice note.");
    } finally {
      setBusy(false);
    }
  }

  async function handleUploadSubmit(event: FormEvent) {
    event.preventDefault();
    if (!file) {
      setError("Select a later voice recording to compare.");
      return;
    }
    await runCompare({ file });
  }

  async function handleReloadDiff() {
    setBusy(true);
    setError(null);
    try {
      const comp = await getDiff(agreement.id);
      await syncDraft(comp);
      setIsConflict(false);
    } catch (err) {
      applyFailure(err, "Could not reload the latest comparison.");
    } finally {
      setBusy(false);
    }
  }

  async function sendDecision(decision: DiffDecision) {
    if (!comparison) return;
    setBusy(true);
    setError(null);
    setIsConflict(false);
    try {
      const updated = await patchDiff(agreement.id, {
        revision: comparison.revision,
        changes: [decision],
      });
      await syncDraft(updated);
    } catch (err) {
      applyFailure(err, "Could not save your diff decision.");
    } finally {
      setBusy(false);
    }
  }

  function beginEdit(row: DiffRow) {
    if (!row.after) return;
    setEditingRowId(row.id);
    setEditText(row.after.text);
    setEditKind(row.after.kind === "outside" ? "included" : row.after.kind);
    setError(null);
  }

  async function submitEdit(event: FormEvent) {
    event.preventDefault();
    if (!editingRowId || !editText.trim()) return;
    await sendDecision({
      id: editingRowId,
      action: "edit",
      text: editText.trim(),
      kind: editKind,
    });
  }

  function renderPassageChips(sourceIds: number[]) {
    if (!comparison) return null;
    return sourceIds.map((id) => {
      const passage = comparison.note.passages.find((p) => p.id === id);
      const timeLabel =
        passage?.start_ms !== null && passage?.start_ms !== undefined && passage?.end_ms !== null
          ? ` · ${formatMs(passage.start_ms)}–${formatMs(passage.end_ms)}`
          : "";
      const active = highlightedPassages.includes(id);
      return (
        <button
          key={id}
          type="button"
          className={`code-chip code-chip-btn${active ? " active" : ""}`}
          onClick={() => setHighlightedPassages([id])}
          title="Highlight spoken clip"
        >
          S{id}
          {timeLabel}
        </button>
      );
    });
  }

  function renderDiffLines(row: DiffRow) {
    if (row.operation === "add" && row.after) {
      return (
        <div className="diff-line diff-line-add">
          <span className="diff-gutter">+</span>
          <span className="diff-content">{row.after.text}</span>
        </div>
      );
    }
    if (row.operation === "remove" && row.before) {
      return (
        <div className="diff-line diff-line-remove">
          <span className="diff-gutter">−</span>
          <span className="diff-content">{row.before.text}</span>
        </div>
      );
    }
    if (row.operation === "modify" && row.before && row.after) {
      return (
        <>
          <div className="diff-line diff-line-remove">
            <span className="diff-gutter">−</span>
            <span className="diff-content">{row.before.text}</span>
          </div>
          <div className="diff-line diff-line-add">
            <span className="diff-gutter">+</span>
            <span className="diff-content">{row.after.text}</span>
          </div>
        </>
      );
    }
    const unchangedText = row.before?.text ?? row.after?.text ?? "";
    return (
      <div className="diff-line diff-line-unchanged">
        <span className="diff-gutter">=</span>
        <span className="diff-content">{unchangedText}</span>
      </div>
    );
  }

  return (
    <div className="workspace-grid">
      <div className="stack-md">
        {(showUploadForm || !comparison) && (
          <section className="card">
            <div className="card-header">
              <div>
                <h2 className="page-title" style={{ fontSize: "18px" }}>
                  {comparison
                    ? "Replace active comparison"
                    : `Compare a voice note against V${activeBaseVer}`}
                </h2>
                <p className="page-subtitle">
                  Upload a later client recording to generate a Git-style comparison and updated draft.
                </p>
              </div>
              {comparison && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setReplacing(false)}
                >
                  Cancel
                </button>
              )}
            </div>

            <div className="card-body stack-md">
              {error && (
                <div className="alert alert-error" role="alert">
                  <span>{error}</span>
                  <div className="row-wrap">
                    {retryNoteId && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={busy}
                        onClick={() => runCompare({ note_id: retryNoteId })}
                      >
                        <RotateCcw size={13} aria-hidden="true" />
                        Retry comparison
                      </button>
                    )}
                    {isConflict && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={busy}
                        onClick={handleReloadDiff}
                      >
                        <RefreshCw size={13} aria-hidden="true" />
                        Reload latest
                      </button>
                    )}
                  </div>
                </div>
              )}

              {reusableNote && (
                <div className="inset-card row-wrap" style={{ justifyContent: "space-between" }}>
                  <div className="stack-sm" style={{ gap: "2px" }}>
                    <strong style={{ fontSize: "13.5px" }}>Reuse analysed voice note</strong>
                    <span style={{ fontSize: "12.5px", color: "var(--ink-secondary)" }}>
                      {reusableNote.summary}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={busy}
                    onClick={() => runCompare({ note_id: reusableNote.note_id })}
                  >
                    {busy ? "Comparing…" : "Compare this note"}
                  </button>
                </div>
              )}

              <form className="stack-md" onSubmit={handleUploadSubmit}>
                <label className="dropzone">
                  <div className="row-wrap">
                    <Upload size={16} aria-hidden="true" />
                    <span className="field-label">
                      {file ? file.name : "Upload a later voice note (WAV, MP3, M4A)"}
                    </span>
                  </div>
                  <input
                    aria-label="Comparison audio file"
                    type="file"
                    accept="audio/*,.wav,.mp3,.m4a,.ogg,.webm,.aac,.flac"
                    onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                  />
                </label>

                <div className="row-wrap" style={{ justifyContent: "flex-end" }}>
                  <button type="submit" className="btn btn-primary" disabled={busy || !file}>
                    <GitCompare size={15} aria-hidden="true" />
                    {busy ? "Comparing with baseline…" : "Compare with baseline"}
                  </button>
                </div>
              </form>
            </div>
          </section>
        )}

        {comparison && (
          <section className="card">
            <div className="card-header">
              <div className="stack-sm" style={{ gap: "6px" }}>
                <div className="row-wrap">
                  <h2 className="page-title" style={{ fontSize: "19px" }}>
                    Changes: V{comparison.base_version} → V{comparison.base_version + 1} Draft
                  </h2>
                  <span className="pill pill-draft">Diff Rev {comparison.revision}</span>
                </div>
                <p className="page-subtitle">
                  Review proposed additions, modifications, and removals before previewing or sharing V{comparison.base_version + 1}.
                </p>
              </div>

              <div className="row-wrap">
                <div className="mode-tabs" role="tablist" aria-label="Comparison view">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={viewMode === "diff"}
                    className={`mode-tab${viewMode === "diff" ? " active" : ""}`}
                    onClick={() => setViewMode("diff")}
                  >
                    Git Diff ({comparison.rows.filter((r) => r.operation !== "unchanged").length} changes)
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={viewMode === "draft"}
                    className={`mode-tab${viewMode === "draft" ? " active" : ""}`}
                    onClick={() => setViewMode("draft")}
                  >
                    V{comparison.base_version + 1} Draft Preview
                  </button>
                </div>

                {!showUploadForm && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={busy}
                    onClick={() => setReplacing(true)}
                  >
                    Compare another note
                  </button>
                )}
                {onOpenVersions && (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={onOpenVersions}
                  >
                    Share, PDF &amp; Approve
                  </button>
                )}
              </div>
            </div>

            <div className="card-body stack-md">
              {!showUploadForm && error && (
                <div className="alert alert-error" role="alert">
                  <span>{error}</span>
                  {isConflict && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={busy}
                      onClick={handleReloadDiff}
                    >
                      <RefreshCw size={13} aria-hidden="true" />
                      Reload latest
                    </button>
                  )}
                </div>
              )}

              {viewMode === "diff" ? (
                <>
                  <div className="diff-list">
                    {comparison.rows.map((row) => {
                      const badge = row.review ? REVIEW_BADGE[row.review] : null;
                      return (
                        <div key={row.id} className="diff-card" data-diff-id={row.id}>
                          <div className="diff-card-header">
                            <div className="row-wrap" style={{ gap: "7px" }}>
                              <span className="code-chip">{row.id}</span>
                              <span className="pill">{OPERATION_LABEL[row.operation]}</span>
                              {badge && <span className={badge.className}>{badge.label}</span>}
                              {renderPassageChips(row.source_ids)}
                            </div>

                            {row.review !== null && editingRowId !== row.id && (
                              <div className="clause-actions">
                                <button
                                  type="button"
                                  className="btn btn-sm"
                                  aria-label={`Accept ${row.id}`}
                                  disabled={busy}
                                  onClick={() => sendDecision({ id: row.id, action: "accept" })}
                                >
                                  <Check size={13} aria-hidden="true" />
                                  Accept
                                </button>
                                {row.after && (
                                  <button
                                    type="button"
                                    className="btn btn-sm"
                                    aria-label={`Edit ${row.id}`}
                                    disabled={busy}
                                    onClick={() => beginEdit(row)}
                                  >
                                    <Edit3 size={13} aria-hidden="true" />
                                    Edit
                                  </button>
                                )}
                                <button
                                  type="button"
                                  className="btn btn-sm btn-danger-ghost"
                                  aria-label={`Dismiss ${row.id}`}
                                  disabled={busy}
                                  onClick={() => sendDecision({ id: row.id, action: "dismiss" })}
                                >
                                  <X size={13} aria-hidden="true" />
                                  Dismiss
                                </button>
                              </div>
                            )}
                          </div>

                          <div className="diff-lines">{renderDiffLines(row)}</div>

                          {row.review === "needs_confirmation" && (
                            <div className="diff-warning">
                              Proposes reversing an exclusion. V{comparison.base_version + 1} keeps it excluded until you explicitly Accept or Edit.
                            </div>
                          )}

                          {editingRowId === row.id && (
                            <form
                              className="card-body stack-sm"
                              style={{ borderTop: "1px solid var(--border)" }}
                              onSubmit={submitEdit}
                            >
                              <div className="row-wrap">
                                <select
                                  aria-label={`Category for ${row.id}`}
                                  className="select"
                                  style={{ width: "auto" }}
                                  value={editKind}
                                  onChange={(e) =>
                                    setEditKind(e.target.value as Exclude<TermKind, "outside">)
                                  }
                                >
                                  <option value="included">Included</option>
                                  <option value="excluded">Excluded</option>
                                  <option value="financial">Financial</option>
                                  <option value="deadline">Deadline</option>
                                  <option value="condition">Condition</option>
                                </select>
                              </div>
                              <input
                                aria-label={`Edit wording for ${row.id}`}
                                className="input"
                                value={editText}
                                onChange={(e) => setEditText(e.target.value)}
                              />
                              <div className="row-wrap" style={{ justifyContent: "flex-end" }}>
                                <button
                                  type="button"
                                  className="btn btn-sm"
                                  onClick={() => setEditingRowId(null)}
                                >
                                  Cancel
                                </button>
                                <button
                                  type="submit"
                                  className="btn btn-primary btn-sm"
                                  disabled={busy || !editText.trim()}
                                >
                                  Save &amp; accept
                                </button>
                              </div>
                            </form>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  {comparison.outside_agreement.length > 0 && (
                    <div className="inset-card stack-sm">
                      <div>
                        <h3 className="section-label" style={{ margin: 0 }}>
                          Others / Outside agreement
                        </h3>
                        <p style={{ margin: "2px 0 0", fontSize: "12.5px", color: "var(--ink-muted)" }}>
                          Price enquiries, deferred work, conditional remarks, and unrelated conversation kept out of the draft.
                        </p>
                      </div>
                      <div className="clause-list">
                        {comparison.outside_agreement.map((item, idx) => (
                          <div key={idx} className="clause-row">
                            <div className="clause-main">
                              <div className="clause-top">
                                <span className="pill">{OPERATION_LABEL[item.operation]}</span>
                                {item.target_id && <span className="code-chip">{item.target_id}</span>}
                                {renderPassageChips(item.source_ids)}
                              </div>
                              <p className="clause-text">{item.text}</p>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              ) : (
                proposedDraft && (
                  <div className="stack-md">
                    <div className="alert alert-info">
                      <span>
                        Previewing proposed <strong>V{proposedDraft.version} Draft</strong> (Rev {proposedDraft.revision}). Baseline V{comparison.base_version} remains unchanged until approval.
                      </span>
                    </div>

                    {CLAUSE_GROUPS.map(({ kind, title }) => {
                      const items = proposedDraft.terms.filter((t) => t.kind === kind);
                      if (items.length === 0) return null;
                      return (
                        <div key={kind} className="clause-group">
                          <h3 className="section-label">{title}</h3>
                          <div className="clause-list">
                            {items.map((term) => (
                              <div key={term.id} className="clause-row">
                                <div className="clause-main">
                                  <div className="clause-top">
                                    <span className="code-chip">{term.id}</span>
                                    <span
                                      className={`pill ${term.source === "note" ? "pill-approved" : ""}`}
                                    >
                                      {term.source === "note" ? "From voice note" : `From V${comparison.base_version}`}
                                    </span>
                                    {term.edited && <span className="pill">Edited</span>}
                                  </div>
                                  <p className="clause-text">{term.text}</p>
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )
              )}
            </div>
          </section>
        )}
      </div>

      {comparison ? (
        <SourceEvidenceRail
          title="Comparison Voice Note"
          sourceKind="voice"
          noteId={comparison.note.note_id}
          playbackLabel={comparison.note.transcript?.playback}
          durationMs={comparison.note.transcript?.duration_ms}
          passages={comparison.note.passages}
          highlightedIds={highlightedPassages}
          rawTranscript={comparison.note.transcript?.transcript ?? null}
        />
      ) : (
        <aside className="inset-card stack-sm">
          <h3 className="section-label" style={{ margin: 0 }}>How comparison works</h3>
          <ul className="bullet-list">
            <li>Omission alone changes nothing — unmentioned V1 clauses stay intact.</li>
            <li>Price enquiries and deferred requests stay in <strong>Others / Outside agreement</strong>.</li>
            <li>Every finding links back to its transcript passage and playable audio.</li>
          </ul>
        </aside>
      )}
    </div>
  );
}
