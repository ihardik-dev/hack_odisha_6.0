import { useEffect, useState } from "react";
import { FileCheck2, GitCompare, History, MessageSquareQuote, MessageSquareText } from "lucide-react";
import {
  ApiError,
  createAgreement,
  getAgreement,
  getDiff,
  getProposedDraft,
  listVersions,
  type Agreement,
  type AgreementVersion,
  type Analysis,
  type Comparison,
  type ProposedAgreement,
} from "./api";
import { AgreementEditor } from "./components/AgreementEditor";
import { AskAiPanel } from "./components/AskAiPanel";
import { ComparisonWorkspace } from "./components/ComparisonWorkspace";
import { ConversationWorkspace } from "./components/ConversationWorkspace";
import { CreateAgreementPanel } from "./components/CreateAgreementPanel";
import { SavedAgreementsPanel } from "./components/SavedAgreementsPanel";
import { ShareViewer } from "./components/ShareViewer";
import { VersionsWorkspace } from "./components/VersionsWorkspace";

type AppSection = "conversation" | "agreement";
type AgreementTab = "baseline" | "compare" | "versions" | "ask";

function parseShareToken(pathname: string): string | null {
  const match = pathname.match(/^\/share\/([^/]+)\/?$/);
  return match ? decodeURIComponent(match[1]) : null;
}

export function App() {
  const [shareToken, setShareToken] = useState<string | null>(() =>
    parseShareToken(window.location.pathname),
  );
  const [openedFromWorkspace, setOpenedFromWorkspace] = useState(false);

  const [section, setSection] = useState<AppSection>("conversation");
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [agreement, setAgreement] = useState<Agreement | null>(null);
  const [agreementTab, setAgreementTab] = useState<AgreementTab>("baseline");
  const [comparison, setComparison] = useState<Comparison | null>(null);
  const [proposedDraft, setProposedDraft] = useState<ProposedAgreement | null>(null);
  const [latestApprovedVersion, setLatestApprovedVersion] = useState<number | null>(null);
  const [handoffError, setHandoffError] = useState<string | null>(null);
  const [handoffLoading, setHandoffLoading] = useState(false);
  const [showSavedAgreements, setShowSavedAgreements] = useState(false);

  useEffect(() => {
    function handlePopState() {
      setShareToken(parseShareToken(window.location.pathname));
    }
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  function resetComparison() {
    setComparison(null);
    setProposedDraft(null);
  }

  async function hydrateAgreementState(agr: Agreement) {
    setAgreement(agr);
    setAgreementTab("baseline");
    resetComparison();
    setLatestApprovedVersion(null);

    try {
      const history = await listVersions(agr.id);
      setLatestApprovedVersion(history.latest_approved_version);
    } catch {
      // Versions fallback stays null until loaded in Versions tab.
    }

    if (agr.status === "confirmed") {
      await hydrateComparison(agr.id);
    }
  }

  async function hydrateComparison(agreementId: string) {
    try {
      const [diff, draft] = await Promise.all([
        getDiff(agreementId),
        getProposedDraft(agreementId),
      ]);
      setComparison(diff);
      setProposedDraft(draft);
    } catch (err) {
      if (err instanceof ApiError && (err.status === 404 || err.status === 409)) {
        resetComparison();
      }
    }
  }

  async function handleCreateAgreementFromNote(noteId: string) {
    setHandoffLoading(true);
    setHandoffError(null);
    try {
      const created = await createAgreement({ note_id: noteId });
      await hydrateAgreementState(created);
      setSection("agreement");
    } catch (err) {
      setHandoffError(
        err instanceof ApiError ? err.message : "Could not create an agreement from this note.",
      );
      setSection("agreement");
    } finally {
      setHandoffLoading(false);
    }
  }

  async function openCompareTab() {
    setAgreementTab("compare");
    if (agreement && !comparison) {
      await hydrateComparison(agreement.id);
    }
  }

  function handleVersionApproved(approved: AgreementVersion) {
    setLatestApprovedVersion((prev) => Math.max(prev ?? 0, approved.version));
    setAgreement((prev) => {
      if (!prev) return prev;
      if (approved.version === 1 && prev.status === "draft") {
        return { ...prev, status: "confirmed" };
      }
      return prev;
    });
    if (comparison && approved.version >= comparison.base_version + 1) {
      resetComparison();
    }
  }

  function openShareToken(token: string) {
    setOpenedFromWorkspace(true);
    setShareToken(token);
    window.history.pushState({}, "", `/share/${encodeURIComponent(token)}`);
  }

  async function handleOpenSavedAgreement(agreementId: string) {
    const loaded = await getAgreement(agreementId);
    await hydrateAgreementState(loaded);
    setShowSavedAgreements(false);
    setHandoffError(null);
    setSection("agreement");
  }

  function closeShareView() {
    setShareToken(null);
    setOpenedFromWorkspace(false);
    window.history.pushState({}, "", "/");
  }

  if (shareToken) {
    return (
      <ShareViewer
        key={shareToken}
        token={shareToken}
        onBackToWorkspace={openedFromWorkspace ? closeShareView : undefined}
        onApproved={handleVersionApproved}
      />
    );
  }

  const refreshToken = [
    agreement?.revision ?? 0,
    agreement?.status ?? "",
    comparison?.revision ?? 0,
    latestApprovedVersion ?? 0,
  ].join(":");

  return (
    <div>
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand">
            <span className="brand-mark" aria-hidden="true">SD</span>
            <span>ScopeDiff</span>
          </div>

          {agreement && (
            <div className="topbar-meta">
              {latestApprovedVersion ? (
                <span className="pill pill-approved">V{latestApprovedVersion} Approved</span>
              ) : (
                <span className={`pill ${agreement.status === "confirmed" ? "pill-confirmed" : "pill-draft"}`}>
                  {agreement.status === "confirmed" ? "V1 Confirmed" : `V1 Draft · Rev ${agreement.revision}`}
                </span>
              )}
            </div>
          )}
        </div>
      </header>

      <main className="shell">
        <div className="entry-switcher" role="tablist" aria-label="Start workflow">
          <button
            type="button"
            role="tab"
            aria-selected={section === "conversation"}
            className={`entry-card${section === "conversation" ? " active" : ""}`}
            onClick={() => setSection("conversation")}
          >
            <span className="entry-card-title">
              <MessageSquareText size={16} aria-hidden="true" />
              Summarise a conversation
            </span>
            <span className="entry-card-desc">
              Transcribe a voice note, review decisions &amp; open questions, and keep playback linked.
            </span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={section === "agreement"}
            className={`entry-card${section === "agreement" ? " active" : ""}`}
            onClick={() => setSection("agreement")}
          >
            <span className="entry-card-title">
              <FileCheck2 size={16} aria-hidden="true" />
              Create an agreement
            </span>
            <span className="entry-card-desc">
              Draft V1 from a voice note, contract PDF, or typed terms and confirm your baseline.
            </span>
          </button>
        </div>

        {handoffLoading && (
          <div className="alert alert-info" style={{ marginBottom: "16px" }}>
            <span>Creating V1 draft from your analysed voice note…</span>
          </div>
        )}
        {handoffError && section === "agreement" && (
          <div className="alert alert-error" role="alert" style={{ marginBottom: "16px" }}>
            <span>{handoffError}</span>
          </div>
        )}

        {section === "conversation" ? (
          <ConversationWorkspace
            analysis={analysis}
            onAnalyzed={setAnalysis}
            onCreateAgreementFromNote={handleCreateAgreementFromNote}
          />
        ) : (
          <>
            {showSavedAgreements && (
              <SavedAgreementsPanel
                activeAgreementId={agreement?.id ?? null}
                onOpen={handleOpenSavedAgreement}
                onDeleted={(deletedId) => {
                  if (agreement?.id === deletedId) {
                    setAgreement(null);
                    setAgreementTab("baseline");
                    setLatestApprovedVersion(null);
                    resetComparison();
                    setHandoffError(null);
                  }
                }}
                onClose={() => setShowSavedAgreements(false)}
              />
            )}
            {agreement ? (
          <div>
            <div className="subtabs" role="tablist" aria-label="Agreement stage">
              <button
                type="button"
                role="tab"
                aria-selected={agreementTab === "baseline"}
                className={`subtab${agreementTab === "baseline" ? " active" : ""}`}
                onClick={() => setAgreementTab("baseline")}
              >
                <FileCheck2 size={14} aria-hidden="true" />
                {agreement.status === "confirmed" ? "Baseline (V1)" : "V1 Draft"}
              </button>

              {agreement.status === "confirmed" && (
                <button
                  type="button"
                  role="tab"
                  aria-selected={agreementTab === "compare"}
                  className={`subtab${agreementTab === "compare" ? " active" : ""}`}
                  onClick={openCompareTab}
                >
                  <GitCompare size={14} aria-hidden="true" />
                  Compare &amp; V{(latestApprovedVersion ?? agreement.version) + 1} Draft
                </button>
              )}

              <button
                type="button"
                role="tab"
                aria-selected={agreementTab === "versions"}
                className={`subtab${agreementTab === "versions" ? " active" : ""}`}
                onClick={() => setAgreementTab("versions")}
              >
                <History size={14} aria-hidden="true" />
                Versions, Share &amp; PDF
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={agreementTab === "ask"}
                className={`subtab${agreementTab === "ask" ? " active" : ""}`}
                onClick={() => setAgreementTab("ask")}
              >
                <MessageSquareQuote size={14} aria-hidden="true" />
                Ask AI
              </button>
            </div>

            {agreementTab === "ask" ? (
              <AskAiPanel
                key={`agr-${agreement.id}`}
                mode="agreement"
                targetId={agreement.id}
                layout="split"
              />
            ) : agreementTab === "versions" ? (
              <VersionsWorkspace
                key={`${agreement.id}-versions`}
                agreement={agreement}
                refreshToken={refreshToken}
                onVersionApproved={handleVersionApproved}
                onOpenShareToken={openShareToken}
              />
            ) : agreement.status === "confirmed" && agreementTab === "compare" ? (
              <ComparisonWorkspace
                key={`${agreement.id}-compare`}
                agreement={agreement}
                baselineVersion={latestApprovedVersion ?? agreement.version}
                existingNote={analysis}
                comparison={comparison}
                proposedDraft={proposedDraft}
                onComparisonUpdated={(comp, draft) => {
                  setComparison(comp);
                  setProposedDraft(draft);
                }}
                onOpenVersions={() => setAgreementTab("versions")}
              />
            ) : (
              <AgreementEditor
                key={agreement.id}
                agreement={agreement}
                baselineVersion={latestApprovedVersion ?? agreement.version}
                onUpdated={setAgreement}
                onReset={() => {
                  setAgreement(null);
                  setAgreementTab("baseline");
                  setLatestApprovedVersion(null);
                  resetComparison();
                  setHandoffError(null);
                }}
                onOpenCompare={openCompareTab}
                onOpenSaved={() => setShowSavedAgreements((prev) => !prev)}
              />
            )}
          </div>
        ) : (
            <CreateAgreementPanel
              existingNote={analysis}
              onCreated={(created) => {
                setHandoffError(null);
                setShowSavedAgreements(false);
                void hydrateAgreementState(created);
              }}
              onOpenSaved={() => setShowSavedAgreements((prev) => !prev)}
            />
        )}
          </>
        )}
      </main>
    </div>
  );
}

export default App;
