import { useEffect, useState } from "react";
import { Check, Copy, ExternalLink, History, RefreshCw, Share2 } from "lucide-react";
import {
  ApiError,
  approveContract,
  contractPdfUrl,
  createShareLink,
  listVersions,
  type Agreement,
  type AgreementVersion,
  type ShareLinkResponse,
  type VersionHistory,
} from "../api";
import { SharedDocumentView } from "./SharedDocumentView";
import { SourceEvidenceRail } from "./SourceEvidenceRail";

interface VersionsWorkspaceProps {
  agreement: Agreement;
  refreshToken: string;
  onVersionApproved: (approved: AgreementVersion) => void;
  onOpenShareToken: (token: string) => void;
}

export function VersionsWorkspace({
  agreement,
  refreshToken,
  onVersionApproved,
  onOpenShareToken,
}: VersionsWorkspaceProps) {
  const [history, setHistory] = useState<VersionHistory | null>(null);
  const [selectedVer, setSelectedVer] = useState<number | null>(null);
  const [shareLink, setShareLink] = useState<ShareLinkResponse | null>(null);
  const [copied, setCopied] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [highlightedPassages, setHighlightedPassages] = useState<number[]>([]);

  async function loadHistory(preferredVersion?: number) {
    setLoading(true);
    setError(null);
    try {
      const data = await listVersions(agreement.id);
      setHistory(data);
      const target = preferredVersion ?? selectedVer;
      const stillExists = target !== null && data.versions.some((v) => v.version === target);
      if (stillExists) {
        setSelectedVer(target);
      } else if (data.versions.length > 0) {
        setSelectedVer(data.versions[data.versions.length - 1].version);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not load version history.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadHistory();
  }, [agreement.id, refreshToken]);

  const currentView =
    history?.versions.find((v) => v.version === selectedVer) ??
    history?.versions[history.versions.length - 1] ??
    null;

  const activeSourceInfo = currentView
    ? history?.sources?.[String(currentView.version)] ?? null
    : null;

  useEffect(() => {
    setHighlightedPassages([]);
  }, [currentView?.version]);

  const canApproveSelected = Boolean(
    currentView &&
      history &&
      currentView.version > (history.latest_approved_version ?? 0) &&
      currentView.status !== "approved",
  );

  async function handleShare() {
    if (!currentView) return;
    setBusy(true);
    setError(null);
    setCopied(false);
    try {
      const link = await createShareLink(agreement.id, currentView.version);
      setShareLink(link);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not generate share link.");
    } finally {
      setBusy(false);
    }
  }

  async function handleApprove() {
    if (!currentView) return;
    setBusy(true);
    setError(null);
    try {
      const approved = await approveContract(agreement.id, currentView.version, currentView.revision);
      await loadHistory(approved.version);
      setShareLink(null);
      onVersionApproved(approved);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not approve this version.");
    } finally {
      setBusy(false);
    }
  }

  async function copyUrl(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  if (loading && !history) {
    return (
      <div className="card">
        <div className="card-body">
          <p style={{ margin: 0, color: "var(--ink-secondary)" }}>Loading version history…</p>
        </div>
      </div>
    );
  }

  const sharePageUrl = shareLink ? `${window.location.origin}/share/${shareLink.token}` : "";

  return (
    <div className="workspace-grid">
      <div className="stack-md">
        {history && (
          <div className="card">
            <div className="card-header">
              <div>
                <h2 className="page-title" style={{ fontSize: "18px" }}>
                  Version History
                </h2>
                <p className="page-subtitle">
                  Each approval creates a new version and preserves earlier versions. Private audio and outside chatter are excluded.
                </p>
              </div>
              <button
                type="button"
                className="btn btn-sm"
                disabled={loading || busy}
                onClick={() => loadHistory()}
              >
                <RefreshCw size={13} aria-hidden="true" />
                Refresh
              </button>
            </div>
            <div className="card-body">
              <div className="version-list" role="tablist" aria-label="Agreement versions">
                {history.versions.map((ver) => (
                  <button
                    key={ver.version}
                    type="button"
                    role="tab"
                    aria-selected={currentView?.version === ver.version}
                    className={`version-chip${currentView?.version === ver.version ? " active" : ""}`}
                    onClick={() => {
                      setSelectedVer(ver.version);
                      setShareLink(null);
                      setError(null);
                    }}
                  >
                    <span className="mono">V{ver.version}</span>
                    <span
                      className={`pill ${
                        ver.status === "approved"
                          ? "pill-approved"
                          : ver.status === "confirmed"
                            ? "pill-confirmed"
                            : "pill-draft"
                      }`}
                    >
                      {ver.status === "approved"
                        ? "Approved"
                        : ver.status === "confirmed"
                          ? "Baseline"
                          : "Draft"}
                    </span>
                    {ver.changes && (
                      <span className="chip-delta mono">
                        {ver.changes.added_count > 0 && (
                          <span className="commit-stat-add">+{ver.changes.added_count}</span>
                        )}
                        {ver.changes.modified_count > 0 && (
                          <span className="commit-stat-mod">~{ver.changes.modified_count}</span>
                        )}
                        {ver.changes.removed_count > 0 && (
                          <span className="commit-stat-rem">−{ver.changes.removed_count}</span>
                        )}
                        {ver.changes.added_count + ver.changes.modified_count + ver.changes.removed_count === 0 && (
                          <span>0</span>
                        )}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {error && (
          <div className="alert alert-error" role="alert">
            <span>{error}</span>
          </div>
        )}

        {currentView && (
          <SharedDocumentView
            versionView={currentView}
            pdfUrl={contractPdfUrl(agreement.id, currentView.version)}
            initialView={currentView.changes?.previous_version != null ? "changes" : "document"}
            canApprove={canApproveSelected}
            approving={busy}
            onApprove={handleApprove}
            sourcePassages={activeSourceInfo?.source.passages}
            termSourceIds={activeSourceInfo?.term_source_ids}
            highlightedSourceIds={highlightedPassages}
            onSelectSourceIds={setHighlightedPassages}
            extraActions={
              <button type="button" className="btn btn-sm" disabled={busy} onClick={handleShare}>
                <Share2 size={14} aria-hidden="true" />
                Share V{currentView.version}
              </button>
            }
          >
            {shareLink && shareLink.version_view.version === currentView.version && (
              <div className="share-box" aria-label="Generated share link">
                <strong style={{ fontSize: "13px" }}>
                  Shareable link pinned to {shareLink.version_view.label}
                </strong>
                <div className="share-url-row">
                  <input
                    aria-label="Share URL"
                    className="share-url-input"
                    readOnly
                    value={sharePageUrl}
                  />
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => copyUrl(sharePageUrl)}
                  >
                    {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                    {copied ? "Copied" : "Copy link"}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => onOpenShareToken(shareLink.token)}
                  >
                    <ExternalLink size={13} aria-hidden="true" />
                    Open client view
                  </button>
                </div>
              </div>
            )}
          </SharedDocumentView>
        )}
      </div>

      <aside className="rail-sticky" aria-label="Version provenance and approval history">
        {activeSourceInfo && currentView && (
          <SourceEvidenceRail
            embedded
            title={
              activeSourceInfo.source.kind === "voice"
                ? `V${currentView.version} Source Voice Note`
                : activeSourceInfo.source.kind === "pdf"
                  ? `V${currentView.version} Source PDF`
                  : `V${currentView.version} Source Specifications`
            }
            sourceKind={activeSourceInfo.source.kind}
            noteId={activeSourceInfo.source.note_id}
            playbackLabel={activeSourceInfo.source.transcript?.playback}
            durationMs={activeSourceInfo.source.transcript?.duration_ms}
            passages={activeSourceInfo.source.passages}
            highlightedIds={highlightedPassages}
            rawTranscript={activeSourceInfo.source.transcript?.transcript ?? null}
          />
        )}

        <div className="card">
          <div className="card-header">
            <div className="row-wrap">
              <History size={16} aria-hidden="true" />
              <strong style={{ fontSize: "14px" }}>Approval History</strong>
            </div>
            {history?.latest_approved_version && (
              <span className="pill pill-approved">Latest V{history.latest_approved_version}</span>
            )}
          </div>

          <div className="card-body stack-sm">
            {!history || history.approvals.length === 0 ? (
              <p style={{ margin: 0, fontSize: "13.5px", color: "var(--ink-secondary)" }}>
                No client approvals recorded yet. Opening, sharing, or downloading a draft never counts as approval.
              </p>
            ) : (
              history.approvals.map((item, idx) => (
                <div key={`${item.version}-${idx}`} className="timeline-item">
                  <div className="row-wrap" style={{ justifyContent: "space-between" }}>
                    <span className="pill pill-approved">
                      V{item.version} · {item.decision}
                    </span>
                    <span className="code-chip">{item.channel === "link" ? "via link" : "direct"}</span>
                  </div>
                  {item.recorded_at && (
                    <span className="mono" style={{ fontSize: "12px", color: "var(--ink-muted)" }}>
                      {item.recorded_at}
                    </span>
                  )}
                  <span style={{ fontSize: "12.5px", color: "var(--ink-secondary)" }}>
                    {item.verification_note}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      </aside>
    </div>
  );
}
