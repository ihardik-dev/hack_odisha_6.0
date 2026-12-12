import type { ReactNode } from "react";
import { CheckCircle2, Download, ShieldCheck } from "lucide-react";
import { CLAUSE_GROUPS, type AgreementVersion } from "../api";

interface SharedDocumentViewProps {
  versionView: AgreementVersion;
  pdfUrl: string;
  superseded?: boolean;
  canApprove?: boolean;
  approving?: boolean;
  onApprove?: () => void;
  extraActions?: ReactNode;
  children?: ReactNode;
}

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
  superseded = false,
  canApprove = false,
  approving = false,
  onApprove,
  extraActions,
  children,
}: SharedDocumentViewProps) {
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

        {versionView.terms.length === 0 ? (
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
