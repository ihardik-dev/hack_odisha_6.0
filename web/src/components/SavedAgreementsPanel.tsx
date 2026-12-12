import { useCallback, useEffect, useState } from "react";
import { FolderOpen, RefreshCw, X } from "lucide-react";
import { ApiError, listAgreements, type AgreementSummary } from "../api";

interface SavedAgreementsPanelProps {
  activeAgreementId: string | null;
  onOpen: (agreementId: string) => Promise<void>;
  onClose: () => void;
}

function statusBadge(item: AgreementSummary): { label: string; className: string } {
  if (item.approved_version) {
    return { label: `V${item.approved_version} Approved`, className: "pill pill-confirmed" };
  }
  if (item.status === "confirmed") {
    return { label: `V${item.latest_version} Confirmed`, className: "pill pill-confirmed" };
  }
  return { label: `V${item.latest_version} Draft`, className: "pill pill-draft" };
}

export function SavedAgreementsPanel({
  activeAgreementId,
  onOpen,
  onClose,
}: SavedAgreementsPanelProps) {
  const [items, setItems] = useState<AgreementSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setItems(await listAgreements());
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not load saved agreements.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleOpen(id: string) {
    setOpeningId(id);
    setError(null);
    try {
      await onOpen(id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not open agreement.");
    } finally {
      setOpeningId(null);
    }
  }

  return (
    <section className="card" aria-label="Saved agreements" style={{ marginBottom: "16px" }}>
      <div className="card-header">
        <div>
          <h2 className="section-title" style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <FolderOpen size={16} aria-hidden="true" />
            Saved agreements
          </h2>
          <p className="page-subtitle">
            Reopen any previously created agreement, including its version history and comparisons.
          </p>
        </div>
        <div className="row-wrap">
          <button
            type="button"
            className="btn btn-sm"
            disabled={loading || openingId !== null}
            onClick={() => void load()}
          >
            <RefreshCw size={13} aria-hidden="true" />
            Refresh
          </button>
          <button type="button" className="btn btn-sm" onClick={onClose} aria-label="Close saved agreements">
            <X size={13} aria-hidden="true" />
            Close
          </button>
        </div>
      </div>

      <div className="card-body">
        {error && (
          <div className="alert alert-error" role="alert">
            <span>{error}</span>
          </div>
        )}

        {loading ? (
          <p style={{ margin: 0, fontSize: "13px", color: "var(--ink-muted)" }}>
            Loading saved agreements…
          </p>
        ) : items.length === 0 ? (
          <p style={{ margin: 0, fontSize: "13px", color: "var(--ink-muted)" }}>
            No saved agreements yet. Create your first agreement below.
          </p>
        ) : (
          <div className="clause-list">
            {items.map((item) => {
              const badge = statusBadge(item);
              const isActive = item.id === activeAgreementId;
              const isOpening = openingId === item.id;
              return (
                <div key={item.id} className="clause-row">
                  <div className="clause-main">
                    <div className="clause-top">
                      <span className={badge.className}>{badge.label}</span>
                      <span className="code-chip">{item.source_kind}</span>
                      <span className="code-chip">{item.term_count} clauses</span>
                      <span className="mono" style={{ fontSize: "11.5px", color: "var(--ink-muted)" }}>
                        {item.id.slice(0, 12)}
                      </span>
                    </div>
                    <p className="clause-text" style={{ marginTop: "4px" }}>
                      {item.preview}
                    </p>
                  </div>
                  <div className="clause-actions">
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={openingId !== null || isActive}
                      onClick={() => void handleOpen(item.id)}
                    >
                      {isActive ? "Current" : isOpening ? "Opening…" : "Open"}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
