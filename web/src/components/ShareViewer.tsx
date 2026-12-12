import { useEffect, useState } from "react";
import { ArrowLeft } from "lucide-react";
import {
  ApiError,
  approveShareLink,
  getShareLink,
  sharePdfUrl,
  type AgreementVersion,
  type ShareLinkResponse,
} from "../api";
import { SharedDocumentView } from "./SharedDocumentView";

interface ShareViewerProps {
  token: string;
  onBackToWorkspace?: () => void;
  onApproved?: (approved: AgreementVersion) => void;
}

export function ShareViewer({ token, onBackToWorkspace, onApproved }: ShareViewerProps) {
  const [share, setShare] = useState<ShareLinkResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [approving, setApproving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      setError(null);
      try {
        const data = await getShareLink(token);
        if (active) setShare(data);
      } catch (err) {
        if (active) {
          setError(err instanceof ApiError ? err.message : "Share link unavailable.");
        }
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [token]);

  async function handleApprove() {
    setApproving(true);
    setError(null);
    try {
      const approved = await approveShareLink(token);
      const refreshed = await getShareLink(token);
      setShare(refreshed);
      onApproved?.(approved);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not approve this shared version.");
    } finally {
      setApproving(false);
    }
  }

  return (
    <div>
      <header className="topbar">
        <div className="topbar-inner">
          <div />
          <div className="brand">
            <span className="brand-wordmark">Verbatim</span>
            <span className="brand-sub">· Shared Agreement</span>
          </div>

          <div className="topbar-right">
            {onBackToWorkspace && (
              <button type="button" className="btn btn-sm" onClick={onBackToWorkspace}>
                <ArrowLeft size={14} aria-hidden="true" />
                Back to workspace
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="shell" style={{ maxWidth: "880px" }}>
        {loading && (
          <div className="card">
            <div className="card-body">
              <p style={{ margin: 0, color: "var(--ink-secondary)" }}>Loading shared agreement…</p>
            </div>
          </div>
        )}

        {error && (
          <div className="alert alert-error" role="alert" style={{ marginBottom: "16px" }}>
            <span>{error}</span>
          </div>
        )}

        {share && (
          <SharedDocumentView
            versionView={share.version_view}
            pdfUrl={sharePdfUrl(token)}
            superseded={share.superseded}
            canApprove={share.version_view.status !== "approved" && !share.superseded}
            approving={approving}
            onApprove={handleApprove}
          />
        )}
      </main>
    </div>
  );
}
