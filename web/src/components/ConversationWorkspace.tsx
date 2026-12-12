import { useState, type FormEvent } from "react";
import { ArrowRight, Mic, Upload } from "lucide-react";
import { analyzeNote, ApiError, type Analysis, type OutputFormat, type Passage } from "../api";
import { AskAiPanel } from "./AskAiPanel";
import { SourceEvidenceRail } from "./SourceEvidenceRail";

interface ConversationWorkspaceProps {
  analysis: Analysis | null;
  onAnalyzed: (analysis: Analysis) => void;
  onCreateAgreementFromNote: (noteId: string) => void;
}

function analysisPassages(analysis: Analysis): Passage[] {
  if (analysis.segments.length > 0) {
    return analysis.segments.map((seg, index) => ({
      id: index + 1,
      text: seg.text,
      page: null,
      start_ms: seg.start_ms,
      end_ms: seg.end_ms,
    }));
  }
  return [
    {
      id: 1,
      text: analysis.transcript,
      page: null,
      start_ms: null,
      end_ms: null,
    },
  ];
}

function ListSection({ title, items }: { title: string; items: string[] }) {
  if (items.length === 0) return null;
  return (
    <div>
      <h3 className="section-label">{title}</h3>
      <ul className="bullet-list">
        {items.map((item, idx) => (
          <li key={idx}>{item}</li>
        ))}
      </ul>
    </div>
  );
}

export function ConversationWorkspace({
  analysis,
  onAnalyzed,
  onCreateAgreementFromNote,
}: ConversationWorkspaceProps) {
  const [file, setFile] = useState<File | null>(null);
  const [style, setStyle] = useState<OutputFormat>("transliterate");
  const [timed, setTimed] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!file) {
      setError("Choose an audio file to transcribe and summarise.");
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const result = await analyzeNote(file, style, timed);
      onAnalyzed(result);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not analyse the voice note.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="workspace-grid">
      <div className="stack-md">
        <section className="card">
          <div className="card-header">
            <div>
              <h1 className="page-title">Summarise a conversation</h1>
              <p className="page-subtitle">
                Upload a voice note in English, Hindi, or Hinglish. Normal conversations stay private and never auto-create agreements.
              </p>
            </div>
          </div>

          <form className="card-body stack-md" onSubmit={handleSubmit}>
            {error && (
              <div className="alert alert-error" role="alert">
                <span>{error}</span>
              </div>
            )}

            <label className="dropzone">
              <div className="row-wrap">
                <Upload size={16} aria-hidden="true" />
                <span className="field-label">
                  {file ? file.name : "Select audio recording (WAV, MP3, M4A, up to 10 MB / 5 min)"}
                </span>
              </div>
              <input
                aria-label="Audio file"
                type="file"
                accept="audio/*,.wav,.mp3,.m4a,.ogg,.webm,.aac,.flac"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              />
            </label>

            <div className="row-wrap" style={{ justifyContent: "space-between" }}>
              <div className="row-wrap">
                <label className="row-wrap" style={{ gap: "6px", fontSize: "13.5px" }}>
                  <span style={{ color: "var(--ink-secondary)", fontWeight: 500 }}>Script:</span>
                  <select
                    aria-label="Transcript format"
                    className="select"
                    style={{ width: "auto" }}
                    value={style}
                    onChange={(e) => setStyle(e.target.value as OutputFormat)}
                  >
                    <option value="transliterate">Transliterate (Latin Hinglish)</option>
                    <option value="codemix">Codemix (Hindi + English)</option>
                  </select>
                </label>

                <label className="row-wrap" style={{ gap: "6px", fontSize: "13.5px", cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    checked={timed}
                    onChange={(e) => setTimed(e.target.checked)}
                  />
                  <span>Timed clips (batch mode)</span>
                </label>
              </div>

              <button type="submit" className="btn btn-primary" disabled={loading || !file}>
                <Mic size={15} aria-hidden="true" />
                {loading ? "Transcribing & summarising…" : "Analyse voice note"}
              </button>
            </div>
          </form>
        </section>

        {analysis && (
          <section className="card" aria-label="Conversation summary">
            <div className="card-header">
              <div>
                <h2 className="page-title" style={{ fontSize: "18px" }}>
                  Conversation Summary
                </h2>
                <p className="page-subtitle">
                  Decisions, open questions, and action items preserved without inventing commitments.
                </p>
              </div>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => onCreateAgreementFromNote(analysis.note_id)}
              >
                Create agreement
                <ArrowRight size={15} aria-hidden="true" />
              </button>
            </div>

            <div className="card-body stack-md">
              <div>
                <h3 className="section-label">Summary</h3>
                <p style={{ margin: 0 }}>{analysis.summary}</p>
              </div>

              <div className="inset-card">
                <h3 className="section-label">English Translation</h3>
                <p style={{ margin: 0, fontSize: "14px", color: "var(--ink)" }}>
                  {analysis.english_translation}
                </p>
              </div>

              <ListSection title="Decisions" items={analysis.decisions} />
              <ListSection title="Action Items" items={analysis.action_items} />
              <ListSection title="Open Questions" items={analysis.questions} />
              <ListSection title="Unresolved / Uncertain Points" items={analysis.unresolved_points} />
            </div>
          </section>
        )}

        {analysis && (
          <AskAiPanel key={`conv-${analysis.note_id}`} mode="conversation" targetId={analysis.note_id} />
        )}
      </div>

      {analysis ? (
        <SourceEvidenceRail
          title="Transcript & Spoken Clips"
          sourceKind="voice"
          noteId={analysis.note_id}
          playbackLabel={analysis.playback}
          durationMs={analysis.duration_ms}
          passages={analysisPassages(analysis)}
          rawTranscript={analysis.transcript}
        />
      ) : (
        <aside className="inset-card">
          <h3 className="section-label">Audio & Evidence</h3>
          <p style={{ margin: 0, fontSize: "13.5px", color: "var(--ink-secondary)" }}>
            Once transcribed, your recording, playback controls, and timestamped transcript appear here beside the summary.
          </p>
        </aside>
      )}
    </div>
  );
}
