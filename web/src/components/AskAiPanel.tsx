import { useEffect, useRef, useState, type FormEvent } from "react";
import { FileText, HelpCircle, Play, Send, ShieldAlert, ShieldCheck, Volume2 } from "lucide-react";
import {
  ApiError,
  askAi,
  type AskCitation,
  type AskResponse,
  type SpokenCitation,
} from "../api";
import { formatMs } from "./SourceEvidenceRail";

interface AskAiPanelProps {
  mode: "conversation" | "agreement";
  targetId: string;
  layout?: "stacked" | "split";
}

const SUGGESTED_QUESTIONS: Record<"conversation" | "agreement", string[]> = {
  conversation: [
    "What was decided vs left open?",
    "Did they formally confirm any commitment?",
  ],
  agreement: [
    "Did the client ever approve Razorpay integration?",
    "What changed between V1 and the latest draft?",
  ],
};

function renderVersionBadge(status: "draft" | "confirmed" | "approved", version: number) {
  if (status === "approved") {
    return <span className="pill pill-approved">V{version} Approved</span>;
  }
  if (status === "confirmed") {
    return <span className="pill pill-confirmed">V{version} Confirmed</span>;
  }
  return <span className="pill pill-draft">V{version} Draft</span>;
}

export function AskAiPanel({ mode, targetId, layout = "stacked" }: AskAiPanelProps) {
  const [question, setQuestion] = useState("");
  const [response, setResponse] = useState<AskResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [activeClip, setActiveClip] = useState<{ citation: SpokenCitation; seq: number } | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const pendingSeekSecRef = useRef<number | null>(null);
  const clipEndSecRef = useRef<number | null>(null);

  useEffect(() => {
    const audio = audioRef.current;
    if (!activeClip || !audio) return;
    const { citation } = activeClip;
    const startSec = citation.start_ms !== null ? citation.start_ms / 1000 : 0;
    clipEndSecRef.current = citation.end_ms !== null ? citation.end_ms / 1000 : null;

    if (audio.getAttribute("src") !== citation.audio_url) {
      pendingSeekSecRef.current = startSec;
      audio.src = citation.audio_url;
    }
    audio.currentTime = startSec;
    const maybePromise = audio.play();
    if (maybePromise && typeof maybePromise.catch === "function") {
      maybePromise.catch(() => {});
    }
  }, [activeClip]);

  async function submitQuestion(text: string) {
    const trimmed = text.trim();
    if (!trimmed) return;
    setLoading(true);
    setError(null);
    setActiveClip(null);
    try {
      const result = await askAi(mode, targetId, trimmed);
      setResponse(result);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not get an answer right now.");
    } finally {
      setLoading(false);
    }
  }

  function handleFormSubmit(event: FormEvent) {
    event.preventDefault();
    void submitQuestion(question);
  }

  function playSpokenCitation(citation: SpokenCitation) {
    setActiveClip((prev) => ({ citation, seq: (prev?.seq ?? 0) + 1 }));
  }

  function handleLoadedMetadata() {
    const audio = audioRef.current;
    if (audio && pendingSeekSecRef.current !== null) {
      audio.currentTime = pendingSeekSecRef.current;
      pendingSeekSecRef.current = null;
    }
  }

  function handleTimeUpdate() {
    const audio = audioRef.current;
    const stopAt = clipEndSecRef.current;
    if (audio && stopAt !== null && audio.currentTime >= stopAt) {
      audio.pause();
      clipEndSecRef.current = null;
    }
  }

  function renderCitation(citation: AskCitation, index: number) {
    if (citation.kind === "spoken") {
      const timed = citation.start_ms !== null && citation.end_ms !== null;
      return (
        <div key={`spoken-${index}`} className="citation-card">
          <div className="row-wrap" style={{ justifyContent: "space-between" }}>
            <div className="row-wrap" style={{ gap: "6px" }}>
              <span className="pill">Spoken clip</span>
              <span className="code-chip">S{citation.passage_id}</span>
              <span className="code-chip">
                {timed
                  ? `${formatMs(citation.start_ms!)}–${formatMs(citation.end_ms!)}`
                  : citation.playback}
              </span>
            </div>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => playSpokenCitation(citation)}
            >
              <Play size={12} aria-hidden="true" />
              {timed ? "Play clip" : "Play recording"}
            </button>
          </div>
          <blockquote className="citation-quote">“{citation.quote}”</blockquote>
        </div>
      );
    }

    if (citation.kind === "source") {
      return (
        <div key={`source-${index}`} className="citation-card">
          <div className="row-wrap" style={{ gap: "6px" }}>
            <span className="pill">
              <FileText size={12} aria-hidden="true" />
              {citation.source_kind === "pdf" ? "Contract PDF" : "Manual specs"}
            </span>
            <span className="code-chip">S{citation.passage_id}</span>
            {citation.page !== null && <span className="code-chip">p.{citation.page}</span>}
          </div>
          <blockquote className="citation-quote">“{citation.quote}”</blockquote>
        </div>
      );
    }

    if (citation.kind === "version") {
      return (
        <div key={`version-${index}`} className="citation-card">
          <div className="row-wrap" style={{ gap: "6px" }}>
            {renderVersionBadge(citation.status, citation.version)}
            <span className="code-chip">{citation.term_id}</span>
            <span className="pill">{citation.term_kind}</span>
          </div>
          <p style={{ margin: 0, fontSize: "13.5px" }}>{citation.text}</p>
        </div>
      );
    }

    return (
      <div key={`approval-${index}`} className="citation-card">
        <div className="row-wrap" style={{ gap: "6px" }}>
          <span className={`pill ${citation.decision === "approved" ? "pill-approved" : "pill-draft"}`}>
            {citation.version !== null ? `V${citation.version} · ` : ""}
            {citation.decision}
          </span>
          {citation.recorded_at && <span className="mono" style={{ fontSize: "12px" }}>{citation.recorded_at}</span>}
        </div>
        <p style={{ margin: 0, fontSize: "13.5px", color: "var(--ink-secondary)" }}>{citation.summary}</p>
      </div>
    );
  }

  const questionCard = (
    <section className="card" aria-label="Ask AI">
      <div className="card-header">
        <div>
          <h2 className="page-title" style={{ fontSize: "18px" }}>
            Ask AI
          </h2>
          <p className="page-subtitle">
            {mode === "conversation"
              ? "Ask about this voice note. Answers cite exact spoken excerpts and note approval limits."
              : "Ask across all recordings, agreement versions, and approval records."}
          </p>
        </div>
      </div>

      <div className="card-body stack-md">
        <form className="stack-sm" onSubmit={handleFormSubmit}>
          <div className="ask-form-row">
            <input
              aria-label="Ask AI question"
              className="input"
              placeholder={
                mode === "conversation"
                  ? "e.g. Did the client confirm a deadline or budget?"
                  : "e.g. Did the client ever approve Razorpay integration?"
              }
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
            />
            <button type="submit" className="btn btn-primary" disabled={loading || !question.trim()}>
              <Send size={14} aria-hidden="true" />
              {loading ? "Checking evidence…" : "Ask AI"}
            </button>
          </div>

          <div className="row-wrap" style={{ gap: "6px" }}>
            {SUGGESTED_QUESTIONS[mode].map((prompt) => (
              <button
                key={prompt}
                type="button"
                className="code-chip code-chip-btn"
                disabled={loading}
                onClick={() => {
                  setQuestion(prompt);
                  void submitQuestion(prompt);
                }}
              >
                <HelpCircle size={11} aria-hidden="true" />
                {prompt}
              </button>
            ))}
          </div>
        </form>

        {error && (
          <div className="alert alert-error" role="alert">
            <span>{error}</span>
          </div>
        )}

        {response && (
          <div className="stack-md" aria-label="AI answer">
            <div>
              <h3 className="section-label">Answer</h3>
              <p style={{ margin: 0, fontSize: "15px" }}>{response.answer}</p>
            </div>

            {response.spoken_summary && (
              <div className="inset-card">
                <h3 className="section-label">What was said</h3>
                <p style={{ margin: 0, fontSize: "13.5px" }}>{response.spoken_summary}</p>
              </div>
            )}

            <div className="alert alert-info" style={{ alignItems: "flex-start" }}>
              <div className="row-wrap" style={{ alignItems: "flex-start", gap: "8px" }}>
                <ShieldCheck size={16} aria-hidden="true" style={{ marginTop: "2px", flexShrink: 0 }} />
                <div>
                  <strong style={{ display: "block", fontSize: "13px" }}>Formal Approval Status</strong>
                  <span style={{ fontSize: "13.5px" }}>{response.approval_status}</span>
                </div>
              </div>
            </div>

            {response.missing_evidence && (
              <div className="alert alert-warning" style={{ alignItems: "flex-start" }}>
                <div className="row-wrap" style={{ alignItems: "flex-start", gap: "8px" }}>
                  <ShieldAlert size={16} aria-hidden="true" style={{ marginTop: "2px", flexShrink: 0 }} />
                  <div>
                    <strong style={{ display: "block", fontSize: "13px" }}>Missing Evidence</strong>
                    <span style={{ fontSize: "13.5px" }}>{response.missing_evidence}</span>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );

  const evidenceBlock = (
    <div className="stack-md">
      {activeClip && (
        <div className="card">
          <div className="card-header">
            <div className="row-wrap">
              <Volume2 size={15} aria-hidden="true" />
              <strong style={{ fontSize: "13.5px" }}>
                Evidence Clip (S{activeClip.citation.passage_id})
              </strong>
            </div>
            <span className="pill">{activeClip.citation.playback}</span>
          </div>
          <div className="card-body">
            <audio
              ref={audioRef}
              aria-label="Evidence clip playback"
              controls
              preload="metadata"
              onLoadedMetadata={handleLoadedMetadata}
              onTimeUpdate={handleTimeUpdate}
              style={{ width: "100%" }}
            />
          </div>
        </div>
      )}

      {response && (
        <section className="card" aria-label="Evidence citations">
          <div className="card-header">
            <strong style={{ fontSize: "14px" }}>
              Cited Evidence ({response.citations.length})
            </strong>
          </div>
          <div className="card-body citation-grid">
            {response.citations.length === 0 ? (
              <p style={{ margin: 0, fontSize: "13.5px", color: "var(--ink-secondary)" }}>
                No matching records found for this question.
              </p>
            ) : (
              response.citations.map((c, idx) => renderCitation(c, idx))
            )}
          </div>
        </section>
      )}
    </div>
  );

  if (layout === "split") {
    return (
      <div className="workspace-grid">
        <div className="stack-md">{questionCard}</div>
        <aside className="rail-sticky" aria-label="Cited evidence rail">
          {response ? (
            evidenceBlock
          ) : (
            <>
              {evidenceBlock}
              <div className="inset-card">
                <h3 className="section-label">Evidence-backed answers</h3>
                <p style={{ margin: 0, fontSize: "13.5px", color: "var(--ink-secondary)" }}>
                  Ask a question to inspect cited voice clips, PDF page references, version clauses, and approval history side by side.
                </p>
              </div>
            </>
          )}
        </aside>
      </div>
    );
  }

  return (
    <div className="stack-md">
      {questionCard}
      {evidenceBlock}
    </div>
  );
}
