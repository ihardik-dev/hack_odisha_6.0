import { useEffect, useState, type ReactNode } from "react";
import { CheckCircle2, Download, ShieldCheck } from "lucide-react";
import { CLAUSE_GROUPS, type AgreementVersion, type Passage, type VersionDiffRow } from "../api";

interface SharedDocumentViewProps {
  versionView: AgreementVersion;
  pdfUrl: string;
  initialView?: "document" | "changes";
  superseded?: boolean;
  canApprove?: boolean;
  approving?: boolean;
  onApprove?: () => void;
  sourcePassages?: Passage[];
  termSourceIds?: Record<string, number[]>;
  highlightedSourceIds?: number[];
  onSelectSourceIds?: (ids: number[]) => void;
  extraActions?: ReactNode;
  children?: ReactNode;
}

const OP_LABELS: Record<VersionDiffRow["operation"], { label: string; pillClass: string }> = {
  add: { label: "Added", pillClass: "pill-approved" },
  modify: { label: "Modified", pillClass: "pill-draft" },
  remove: { label: "Removed", pillClass: "pill-excluded" },
  unchanged: { label: "Unchanged", pillClass: "pill-muted" },
};

function statusPill(view: AgreementVersion) {
  if (view.status === "approved") {
    return (
      <span className="pill pill-approved">
        <ShieldCheck size={12} aria-hidden="true" />
        {view.label}
      </span>
    );
  }
  if (view.status === "confirmed") {
    return <span className="pill pill-confirmed">{view.label}</span>;
  }
  return (
    <span className="pill pill-draft">
      {view.label} · Rev {view.revision}
    </span>
  );
}

export function SharedDocumentView({
  versionView,
  pdfUrl,
  initialView = "document",
  superseded = false,
  canApprove = false,
  approving = false,
  onApprove,
  sourcePassages,
  termSourceIds,
  highlightedSourceIds = [],
  onSelectSourceIds,
  extraActions,
  children,
}: SharedDocumentViewProps) {
  const changes = versionView.changes ?? null;
  const [viewMode, setViewMode] = useState<"document" | "changes">(
    changes ? initialView : "document",
  );
  const [showUnchanged, setShowUnchanged] = useState(false);

  useEffect(() => {
    setViewMode(changes ? initialView : "document");
    setShowUnchanged(false);
  }, [versionView.version, initialView, Boolean(changes)]);

  const changedRows = changes ? changes.rows.filter((r) => r.operation !== "unchanged") : [];
  const unchangedRows = changes ? changes.rows.filter((r) => r.operation === "unchanged") : [];
  const totalDelta = changes
    ? changes.added_count + changes.modified_count + changes.removed_count
    : 0;
  const compareTargetLabel =
    changes?.previous_version != null
      ? `Changes vs V${changes.previous_version}`
      : "Initial clauses";
  const visibleRows =
    changes && showUnchanged ? [...changedRows, ...unchangedRows] : changedRows;

  function renderSourceChips(termId: string) {
    const ids = termSourceIds?.[termId] ?? [];
    if (ids.length === 0) return null;
    return ids.map((id) => {
      const passage = sourcePassages?.find((p) => p.id === id);
      const label = passage?.page ? `S${id} · p.${passage.page}` : `S${id}`;
      const isActive = highlightedSourceIds.includes(id);
      return (
        <button
          key={id}
          type="button"
          className={`code-chip code-chip-btn${isActive ? " active" : ""}`}
          onClick={() => onSelectSourceIds?.([id])}
          title="Highlight source passage"
        >
          {label}
        </button>
      );
    });
  }

  return (
    <section className="card" aria-label={`Agreement V${versionView.version}`}>
      <div className="card-header">
        <div className="stack-sm" style={{ gap: "6px" }}>
          <div className="row-wrap">
            <h2 className="page-title" style={{ fontSize: "19px" }}>
              Agreement V{versionView.version}
            </h2>
            {statusPill(versionView)}
          </div>
          <p className="page-subtitle">
            Agreement <span className="mono">{versionView.agreement_id.slice(0, 12)}</span> · Revision{" "}
            <span className="mono">{versionView.revision}</span>
          </p>
        </div>

        <div className="row-wrap">
          <a className="btn btn-sm" href={pdfUrl} download>
            <Download size={14} aria-hidden="true" />
            Download PDF
          </a>
          {extraActions}
          {canApprove && onApprove && (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={approving || superseded || versionView.terms.length === 0}
              onClick={onApprove}
            >
              <CheckCircle2 size={14} aria-hidden="true" />
              {approving ? "Approving…" : `Approve V${versionView.version}`}
            </button>
          )}
        </div>
      </div>

      <div className="card-body stack-md">
        {superseded && (
          <div className="alert alert-warning" role="status">
            <span>
              This snapshot is outdated — the draft was edited or a newer version has already been approved.
            </span>
          </div>
        )}

        {children}

        {changes && (
          <div className="row-wrap" style={{ justifyContent: "space-between" }}>
            <div className="subtabs" role="tablist" aria-label="Version content view" style={{ marginBottom: 0 }}>
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === "changes"}
                className={`subtab${viewMode === "changes" ? " active" : ""}`}
                onClick={() => setViewMode("changes")}
              >
                {compareTargetLabel} ({totalDelta})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === "document"}
                className={`subtab${viewMode === "document" ? " active" : ""}`}
                onClick={() => setViewMode("document")}
              >
                Full Document ({versionView.terms.length})
              </button>
            </div>

            <div className="commit-stat-row" aria-label="Commit change summary">
              {changes.added_count > 0 && (
                <span className="commit-stat commit-stat-add mono">+{changes.added_count} added</span>
              )}
              {changes.modified_count > 0 && (
                <span className="commit-stat commit-stat-mod mono">~{changes.modified_count} modified</span>
              )}
              {changes.removed_count > 0 && (
                <span className="commit-stat commit-stat-rem mono">−{changes.removed_count} removed</span>
              )}
              {totalDelta === 0 && (
                <span className="commit-stat mono">0 changes</span>
              )}
            </div>
          </div>
        )}

        {viewMode === "changes" && changes ? (
          <div className="stack-sm">
            {changedRows.length === 0 ? (
              <div className="inset-card">
                <p style={{ margin: 0, fontSize: "14px", color: "var(--ink-secondary)" }}>
                  {changes.previous_version != null
                    ? `No clause edits, additions, or removals compared to V${changes.previous_version}.`
                    : "No clauses recorded in this version."}
                </p>
              </div>
            ) : (
              <div className="diff-list">
                {visibleRows.map((row) => {
                  const meta = OP_LABELS[row.operation];
                  const kindChanged =
                    row.operation === "modify" && row.before && row.after && row.before.kind !== row.after.kind;
                  return (
                    <article key={row.id} className="diff-card">
                      <div className="diff-card-header">
                        <div className="row-wrap">
                          <span className="code-chip">{row.id}</span>
                          <span className={`pill ${meta.pillClass}`}>{meta.label}</span>
                          {kindChanged && row.before && row.after && (
                            <span className="code-chip">
                              {row.before.kind} → {row.after.kind}
                            </span>
                          )}
                          {(row.after?.kind === "excluded" || row.before?.kind === "excluded") && (
                            <span className="pill pill-excluded">Excluded</span>
                          )}
                          {row.operation !== "remove" && renderSourceChips(row.id)}
                        </div>
                      </div>
                      <div className="diff-lines">
                        {row.before && row.operation !== "unchanged" && (
                          <div className="diff-line diff-line-remove">
                            <span className="diff-gutter" aria-hidden="true">−</span>
                            <span className="diff-content">{row.before.text}</span>
                          </div>
                        )}
                        {row.after && (
                          <div
                            className={`diff-line ${
                              row.operation === "unchanged" ? "diff-line-unchanged" : "diff-line-add"
                            }`}
                          >
                            <span className="diff-gutter" aria-hidden="true">
                              {row.operation === "unchanged" ? " " : "+"}
                            </span>
                            <span className="diff-content">{row.after.text}</span>
                          </div>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            )}

            {unchangedRows.length > 0 && (
              <div>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setShowUnchanged((prev) => !prev)}
                >
                  {showUnchanged
                    ? `Hide ${unchangedRows.length} unchanged`
                    : `Show ${unchangedRows.length} unchanged`}
                </button>
              </div>
            )}
          </div>
        ) : versionView.terms.length === 0 ? (
          <div className="inset-card">
            <p style={{ margin: 0, fontSize: "14px", color: "var(--ink-secondary)" }}>
              No agreement clauses in this version.
            </p>
          </div>
        ) : (
          CLAUSE_GROUPS.map(({ kind, title }) => {
            const items = versionView.terms.filter((t) => t.kind === kind);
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
                          {term.kind === "excluded" && <span className="pill pill-excluded">Excluded</span>}
                          {term.edited && <span className="pill">Edited</span>}
                          {renderSourceChips(term.id)}
                        </div>
                        <p className="clause-text">{term.text}</p>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            );
          })
        )}

        {versionView.approval ? (
          <div className="alert alert-info" style={{ flexDirection: "column", gap: "4px" }}>
            <strong style={{ fontSize: "13.5px" }}>
              Client decision: {versionView.approval.decision} (V{versionView.approval.version})
            </strong>
            <span style={{ fontSize: "12.5px" }}>
              {versionView.approval.recorded_at
                ? `Recorded at ${versionView.approval.recorded_at}`
                : "Recorded"}{" "}
              · Channel: {versionView.approval.channel === "link" ? "Share link" : "Direct"}
            </span>
            <span style={{ fontSize: "12.5px" }}>{versionView.approval.verification_note}</span>
          </div>
        ) : (
          <div className="inset-card">
            <p style={{ margin: 0, fontSize: "13px", color: "var(--ink-secondary)" }}>
              Not client-approved. Viewing, sharing, or downloading a PDF does not count as approval.
            </p>
          </div>
        )}
      </div>
    </section>
  );
}
