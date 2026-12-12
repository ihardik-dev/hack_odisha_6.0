import { useState, type FormEvent } from "react";
import { CheckCircle2, Edit3, FolderOpen, Lock, Plus, RefreshCw, Trash2 } from "lucide-react";
import {
  ApiError,
  CLAUSE_GROUPS,
  confirmBaseline,
  getAgreement,
  patchAgreement,
  type Agreement,
  type Term,
  type TermKind,
} from "../api";
import { SourceEvidenceRail } from "./SourceEvidenceRail";

interface AgreementEditorProps {
  agreement: Agreement;
  baselineVersion?: number;
  onUpdated: (agreement: Agreement) => void;
  onReset: () => void;
  onOpenCompare?: () => void;
  onOpenSaved?: () => void;
}

export function AgreementEditor({
  agreement,
  baselineVersion = agreement.version,
  onUpdated,
  onReset,
  onOpenCompare,
  onOpenSaved,
}: AgreementEditorProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editKind, setEditKind] = useState<TermKind>("included");
  const [editText, setEditText] = useState("");
  const [editSourceIds, setEditSourceIds] = useState<number[]>([]);

  const [showAdd, setShowAdd] = useState(false);
  const [newKind, setNewKind] = useState<TermKind>("included");
  const [newText, setNewText] = useState("");
  const [newSourceIds, setNewSourceIds] = useState<number[]>(() =>
    agreement.source.passages[0] ? [agreement.source.passages[0].id] : [],
  );

  const [highlightedPassages, setHighlightedPassages] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isConflict, setIsConflict] = useState(false);

  const isDraft = agreement.status === "draft";
  const defaultSourceIds = agreement.source.passages[0] ? [agreement.source.passages[0].id] : [];

  function startEdit(term: Term) {
    setEditingId(term.id);
    setEditKind(term.kind);
    setEditText(term.text);
    setEditSourceIds(term.source_ids.length > 0 ? term.source_ids : defaultSourceIds);
    setError(null);
    setIsConflict(false);
  }

  function handleError(err: unknown, fallback: string) {
    if (err instanceof ApiError) {
      setError(err.message);
      setIsConflict(err.status === 409);
    } else {
      setError(fallback);
      setIsConflict(false);
    }
  }

  async function handleReload() {
    setBusy(true);
    setError(null);
    try {
      onUpdated(await getAgreement(agreement.id));
      setIsConflict(false);
      setEditingId(null);
    } catch (err) {
      handleError(err, "Could not reload the agreement.");
    } finally {
      setBusy(false);
    }
  }

  async function saveEdit(event: FormEvent) {
    event.preventDefault();
    if (!editingId || !editText.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await patchAgreement(agreement.id, {
        revision: agreement.revision,
        upsert: [
          {
            id: editingId,
            kind: editKind,
            text: editText.trim(),
            source_ids: editSourceIds.length > 0 ? editSourceIds : defaultSourceIds,
          },
        ],
        remove: [],
      });
      onUpdated(updated);
      setEditingId(null);
    } catch (err) {
      handleError(err, "Could not update the clause.");
    } finally {
      setBusy(false);
    }
  }

  async function removeClause(termId: string) {
    setBusy(true);
    setError(null);
    try {
      const updated = await patchAgreement(agreement.id, {
        revision: agreement.revision,
        upsert: [],
        remove: [termId],
      });
      onUpdated(updated);
    } catch (err) {
      handleError(err, "Could not remove the clause.");
    } finally {
      setBusy(false);
    }
  }

  async function moveOutsideToIncluded(term: Term) {
    setBusy(true);
    setError(null);
    try {
      const updated = await patchAgreement(agreement.id, {
        revision: agreement.revision,
        upsert: [
          {
            id: term.id,
            kind: "included",
            text: term.text,
            source_ids: term.source_ids.length > 0 ? term.source_ids : defaultSourceIds,
          },
        ],
        remove: [],
      });
      onUpdated(updated);
    } catch (err) {
      handleError(err, "Could not move item into agreement scope.");
    } finally {
      setBusy(false);
    }
  }

  async function addClause(event: FormEvent) {
    event.preventDefault();
    if (!newText.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await patchAgreement(agreement.id, {
        revision: agreement.revision,
        upsert: [
          {
            kind: newKind,
            text: newText.trim(),
            source_ids: newSourceIds.length > 0 ? newSourceIds : defaultSourceIds,
          },
        ],
        remove: [],
      });
      onUpdated(updated);
      setNewText("");
      setShowAdd(false);
    } catch (err) {
      handleError(err, "Could not add clause.");
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirm() {
    setBusy(true);
    setError(null);
    try {
      const confirmed = await confirmBaseline(agreement.id, agreement.revision);
      onUpdated(confirmed);
      setEditingId(null);
      setShowAdd(false);
    } catch (err) {
      handleError(err, "Could not confirm V1 baseline.");
    } finally {
      setBusy(false);
    }
  }

  function renderPassageBadges(sourceIds: number[]) {
    return sourceIds.map((id) => {
      const passage = agreement.source.passages.find((p) => p.id === id);
      const label = passage?.page ? `S${id} · p.${passage.page}` : `S${id}`;
      const isActive = highlightedPassages.includes(id);
      return (
        <button
          key={id}
          type="button"
          className={`code-chip code-chip-btn${isActive ? " active" : ""}`}
          onClick={() => setHighlightedPassages([id])}
          title="Highlight source passage"
        >
          {label}
        </button>
      );
    });
  }

  function renderClauseRow(term: Term, inOutsideTray = false) {
    if (editingId === term.id) {
      return (
        <form key={term.id} className="clause-row stack-sm" onSubmit={saveEdit} style={{ display: "flex", flexDirection: "column" }}>
          <div className="row-wrap" style={{ width: "100%" }}>
            <span className="code-chip">{term.id}</span>
            <select
              aria-label="Clause category"
              className="select"
              style={{ width: "auto" }}
              value={editKind}
              onChange={(e) => setEditKind(e.target.value as TermKind)}
            >
              <option value="included">Included</option>
              <option value="excluded">Excluded</option>
              <option value="financial">Financial</option>
              <option value="deadline">Deadline</option>
              <option value="condition">Condition</option>
              <option value="outside">Outside agreement</option>
            </select>
          </div>
          <input
            aria-label="Clause wording"
            className="input"
            value={editText}
            onChange={(e) => setEditText(e.target.value)}
          />
          <div className="row-wrap" style={{ justifyContent: "flex-end" }}>
            <button type="button" className="btn btn-sm" onClick={() => setEditingId(null)}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !editText.trim()}>
              Save change
            </button>
          </div>
        </form>
      );
    }

    return (
      <div key={term.id} className="clause-row">
        <div className="clause-main">
          <div className="clause-top">
            <span className="code-chip">{term.id}</span>
            {term.kind === "excluded" && <span className="pill pill-excluded">Excluded</span>}
            {term.edited && <span className="pill">Edited</span>}
            {renderPassageBadges(term.source_ids)}
          </div>
          <p className="clause-text">{term.text}</p>
        </div>

        {isDraft && (
          <div className="clause-actions">
            {inOutsideTray && (
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy}
                onClick={() => moveOutsideToIncluded(term)}
              >
                Include in V1
              </button>
            )}
            <button
              type="button"
              className="btn btn-sm"
              aria-label={`Edit ${term.id}`}
              disabled={busy}
              onClick={() => startEdit(term)}
            >
              <Edit3 size={13} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="btn btn-sm btn-danger-ghost"
              aria-label={`Remove ${term.id}`}
              disabled={busy}
              onClick={() => removeClause(term.id)}
            >
              <Trash2 size={13} aria-hidden="true" />
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="workspace-grid">
      <div className="stack-md">
        <section className="card">
          <div className="card-header">
            <div className="stack-sm" style={{ gap: "6px" }}>
              <div className="row-wrap">
                <h1 className="page-title">Agreement V1</h1>
                {isDraft ? (
                  <span className="pill pill-draft">V1 Draft · Rev {agreement.revision}</span>
                ) : (
                  <span className="pill pill-confirmed">
                    <Lock size={12} aria-hidden="true" />
                    V1 Confirmed Baseline
                  </span>
                )}
              </div>
              <p className="page-subtitle">
                Source: <span className="mono">{agreement.source.kind}</span> · ID{" "}
                <span className="mono">{agreement.id.slice(0, 12)}</span>
              </p>
            </div>

            <div className="row-wrap">
              {isDraft && (
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={busy}
                  onClick={() => setShowAdd((prev) => !prev)}
                >
                  <Plus size={14} aria-hidden="true" />
                  Add clause
                </button>
              )}
              {onOpenSaved && (
                <button type="button" className="btn btn-sm" onClick={onOpenSaved}>
                  <FolderOpen size={14} aria-hidden="true" />
                  Saved agreements
                </button>
              )}
              <button type="button" className="btn btn-sm" onClick={onReset}>
                New agreement
              </button>
            </div>
          </div>

          <div className="card-body stack-md">
            {error && (
              <div className="alert alert-error" role="alert">
                <span>{error}</span>
                {isConflict && (
                  <button type="button" className="btn btn-sm" disabled={busy} onClick={handleReload}>
                    <RefreshCw size={13} aria-hidden="true" />
                    Reload latest
                  </button>
                )}
              </div>
            )}

            {showAdd && isDraft && (
              <form className="inset-card stack-sm" onSubmit={addClause}>
                <h3 className="section-label" style={{ margin: 0 }}>New Clause</h3>
                <div className="row-wrap">
                  <select
                    aria-label="New clause category"
                    className="select"
                    style={{ width: "auto" }}
                    value={newKind}
                    onChange={(e) => setNewKind(e.target.value as TermKind)}
                  >
                    <option value="included">Included</option>
                    <option value="excluded">Excluded</option>
                    <option value="financial">Financial</option>
                    <option value="deadline">Deadline</option>
                    <option value="condition">Condition</option>
                    <option value="outside">Outside agreement</option>
                  </select>
                  <select
                    aria-label="Source passage reference"
                    className="select"
                    style={{ width: "auto" }}
                    value={newSourceIds[0] ?? ""}
                    onChange={(e) => setNewSourceIds([Number(e.target.value)])}
                  >
                    {agreement.source.passages.map((p) => (
                      <option key={p.id} value={p.id}>
                        Passage S{p.id}{p.page ? ` (p.${p.page})` : ""}
                      </option>
                    ))}
                  </select>
                </div>
                <input
                  aria-label="New clause text"
                  className="input"
                  placeholder="Enter exact requirement or term…"
                  value={newText}
                  onChange={(e) => setNewText(e.target.value)}
                />
                <div className="row-wrap" style={{ justifyContent: "flex-end" }}>
                  <button type="button" className="btn btn-sm" onClick={() => setShowAdd(false)}>
                    Cancel
                  </button>
                  <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !newText.trim()}>
                    Add to draft
                  </button>
                </div>
              </form>
            )}

            {agreement.terms.length === 0 ? (
              <div className="inset-card">
                <p style={{ margin: 0, fontSize: "14px", color: "var(--ink-secondary)" }}>
                  No active agreement clauses yet. Add a clause or promote an item from Others / Outside agreement before confirming V1.
                </p>
              </div>
            ) : (
              CLAUSE_GROUPS.map(({ kind, title }) => {
                const items = agreement.terms.filter((t) => t.kind === kind);
                if (items.length === 0) return null;
                return (
                  <div key={kind} className="clause-group">
                    <h3 className="section-label">{title}</h3>
                    <div className="clause-list">
                      {items.map((term) => renderClauseRow(term))}
                    </div>
                  </div>
                );
              })
            )}

            {agreement.outside_agreement.length > 0 && (
              <div className="inset-card stack-sm" style={{ marginTop: "8px" }}>
                <div>
                  <h3 className="section-label" style={{ margin: 0 }}>
                    Others / Outside agreement
                  </h3>
                  <p style={{ margin: "2px 0 0", fontSize: "12.5px", color: "var(--ink-muted)" }}>
                    Questions, tentative requests, and unresolved remarks excluded from the formal draft.
                  </p>
                </div>
                <div className="clause-list">
                  {agreement.outside_agreement.map((term) => renderClauseRow(term, true))}
                </div>
              </div>
            )}

            <div
              className="row-wrap"
              style={{
                justifyContent: "space-between",
                paddingTop: "14px",
                borderTop: "1px solid var(--border)",
              }}
            >
              {isDraft ? (
                <>
                  <span style={{ fontSize: "12.5px", color: "var(--ink-muted)" }}>
                    Confirming freezes V1 as the comparison baseline. Client approval is recorded separately.
                  </span>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={busy || agreement.terms.length === 0}
                    onClick={handleConfirm}
                  >
                    <CheckCircle2 size={15} aria-hidden="true" />
                    Confirm V1 baseline
                  </button>
                </>
              ) : (
                <div className="alert alert-info" style={{ width: "100%", alignItems: "center" }}>
                  <span>
                    V1 baseline is frozen. Compare a later update (voice note, PDF, or manual input) against V{baselineVersion} to generate V{baselineVersion + 1}.
                  </span>
                  {onOpenCompare && (
                    <button type="button" className="btn btn-primary btn-sm" onClick={onOpenCompare}>
                      Compare update
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        </section>
      </div>

      <SourceEvidenceRail
        title={
          agreement.source.kind === "voice"
            ? "Source Recording & Passages"
            : agreement.source.kind === "pdf"
              ? "Contract PDF Passages"
              : "Entered Specifications"
        }
        sourceKind={agreement.source.kind}
        noteId={agreement.source.note_id}
        playbackLabel={agreement.source.transcript?.playback}
        durationMs={agreement.source.transcript?.duration_ms}
        passages={agreement.source.passages}
        highlightedIds={highlightedPassages}
        rawTranscript={agreement.source.transcript?.transcript ?? null}
      />
    </div>
  );
}
