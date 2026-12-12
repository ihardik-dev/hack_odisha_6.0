import { useState, type FormEvent } from "react";
import { FileText, Mic, PenLine, Upload } from "lucide-react";
import {
  ApiError,
  createAgreement,
  extractPdfPreview,
  type Agreement,
  type Analysis,
  type Source,
} from "../api";

type SourceTab = "voice" | "pdf" | "manual";

interface CreateAgreementPanelProps {
  existingNote: Analysis | null;
  onCreated: (agreement: Agreement) => void;
}

export function CreateAgreementPanel({ existingNote, onCreated }: CreateAgreementPanelProps) {
  const [tab, setTab] = useState<SourceTab>("voice");
  const [voiceFile, setVoiceFile] = useState<File | null>(null);
  const [pdfFile, setPdfFile] = useState<File | null>(null);
  const [pdfPreview, setPdfPreview] = useState<Source | null>(null);
  const [manualText, setManualText] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [offerManualFallback, setOfferManualFallback] = useState(false);

  async function handleVoiceUpload(event: FormEvent) {
    event.preventDefault();
    if (!voiceFile) {
      setError("Select a voice recording first.");
      return;
    }
    setLoading(true);
    setError(null);
    setOfferManualFallback(false);
    try {
      onCreated(await createAgreement({ file: voiceFile }));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not create agreement from audio.");
    } finally {
      setLoading(false);
    }
  }

  async function handleReuseNote() {
    if (!existingNote) return;
    setLoading(true);
    setError(null);
    setOfferManualFallback(false);
    try {
      onCreated(await createAgreement({ note_id: existingNote.note_id }));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not reuse the analysed voice note.");
    } finally {
      setLoading(false);
    }
  }

  async function handlePreviewPdf() {
    if (!pdfFile) {
      setError("Select a PDF file first.");
      return;
    }
    setLoading(true);
    setError(null);
    setOfferManualFallback(false);
    try {
      setPdfPreview(await extractPdfPreview(pdfFile));
    } catch (err) {
      setPdfPreview(null);
      setError(err instanceof ApiError ? err.message : "Could not extract PDF text.");
      setOfferManualFallback(true);
    } finally {
      setLoading(false);
    }
  }

  async function handleCreateFromPdf(event: FormEvent) {
    event.preventDefault();
    if (!pdfFile) {
      setError("Select a PDF file first.");
      return;
    }
    setLoading(true);
    setError(null);
    setOfferManualFallback(false);
    try {
      onCreated(await createAgreement({ file: pdfFile }));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not create agreement from PDF.");
      setOfferManualFallback(true);
    } finally {
      setLoading(false);
    }
  }

  async function handleCreateFromManual(event: FormEvent) {
    event.preventDefault();
    const trimmed = manualText.trim();
    if (!trimmed) {
      setError("Enter the agreed scope, exclusions, or budget terms.");
      return;
    }
    setLoading(true);
    setError(null);
    setOfferManualFallback(false);
    try {
      onCreated(await createAgreement({ text: trimmed }));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not structure the entered terms.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="workspace-grid">
      <section className="card">
        <div className="card-header">
          <div>
            <h1 className="page-title">Create an agreement</h1>
            <p className="page-subtitle">
              Start V1 from a voice note, contract PDF, or typed specifications. You can edit every clause before confirming the baseline.
            </p>
          </div>
        </div>

        <div className="card-body stack-md">
          <div className="source-choice-grid" role="tablist" aria-label="Agreement source">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "voice"}
              className={`choice-tab${tab === "voice" ? " active" : ""}`}
              onClick={() => {
                setTab("voice");
                setError(null);
                setOfferManualFallback(false);
              }}
            >
              <span className="choice-tab-title">
                <Mic size={15} aria-hidden="true" />
                Voice note
              </span>
              <span className="choice-tab-desc">Upload audio or reuse Phase 1 transcript</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={tab === "pdf"}
              className={`choice-tab${tab === "pdf" ? " active" : ""}`}
              onClick={() => {
                setTab("pdf");
                setError(null);
                setOfferManualFallback(false);
              }}
            >
              <span className="choice-tab-title">
                <FileText size={15} aria-hidden="true" />
                Contract PDF
              </span>
              <span className="choice-tab-desc">Extract text with page references</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={tab === "manual"}
              className={`choice-tab${tab === "manual" ? " active" : ""}`}
              onClick={() => {
                setTab("manual");
                setError(null);
                setOfferManualFallback(false);
              }}
            >
              <span className="choice-tab-title">
                <PenLine size={15} aria-hidden="true" />
                Manual input
              </span>
              <span className="choice-tab-desc">Type or paste agreed specifications</span>
            </button>
          </div>

          {error && (
            <div className="alert alert-error" role="alert">
              <span>{error}</span>
              {offerManualFallback && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    setTab("manual");
                    setOfferManualFallback(false);
                    setError(null);
                  }}
                >
                  Enter manually
                </button>
              )}
            </div>
          )}

          {tab === "voice" && (
            <div className="stack-md">
              {existingNote && (
                <div className="inset-card row-wrap" style={{ justifyContent: "space-between" }}>
                  <div className="stack-sm" style={{ gap: "2px" }}>
                    <strong style={{ fontSize: "13.5px" }}>Reuse current session recording</strong>
                    <span style={{ fontSize: "12.5px", color: "var(--ink-secondary)" }}>
                      {existingNote.summary}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={loading}
                    onClick={handleReuseNote}
                  >
                    {loading ? "Extracting V1…" : "Use this voice note"}
                  </button>
                </div>
              )}

              <form className="stack-md" onSubmit={handleVoiceUpload}>
                <label className="dropzone">
                  <div className="row-wrap">
                    <Upload size={16} aria-hidden="true" />
                    <span className="field-label">
                      {voiceFile ? voiceFile.name : "Upload a recorded voice note (WAV, MP3, M4A)"}
                    </span>
                  </div>
                  <input
                    aria-label="Agreement audio file"
                    type="file"
                    accept="audio/*,.wav,.mp3,.m4a,.ogg,.webm,.aac,.flac"
                    onChange={(e) => setVoiceFile(e.target.files?.[0] ?? null)}
                  />
                </label>
                <div className="row-wrap" style={{ justifyContent: "flex-end" }}>
                  <button type="submit" className="btn btn-primary" disabled={loading || !voiceFile}>
                    {loading ? "Transcribing & extracting V1…" : "Create V1 draft"}
                  </button>
                </div>
              </form>
            </div>
          )}

          {tab === "pdf" && (
            <form className="stack-md" onSubmit={handleCreateFromPdf}>
              <label className="dropzone">
                <div className="row-wrap">
                  <Upload size={16} aria-hidden="true" />
                  <span className="field-label">
                    {pdfFile ? pdfFile.name : "Upload a searchable contract PDF (up to 10 MB / 100 pages)"}
                  </span>
                </div>
                <input
                  aria-label="Contract PDF file"
                  type="file"
                  accept="application/pdf,.pdf"
                  onChange={(e) => {
                    setPdfFile(e.target.files?.[0] ?? null);
                    setPdfPreview(null);
                  }}
                />
              </label>

              <div className="row-wrap" style={{ justifyContent: "flex-end" }}>
                <button
                  type="button"
                  className="btn"
                  disabled={loading || !pdfFile}
                  onClick={handlePreviewPdf}
                >
                  Preview extracted pages
                </button>
                <button type="submit" className="btn btn-primary" disabled={loading || !pdfFile}>
                  {loading ? "Extracting V1…" : "Create V1 draft"}
                </button>
              </div>

              {pdfPreview && (
                <div className="inset-card stack-sm">
                  <div className="row-wrap" style={{ justifyContent: "space-between" }}>
                    <h3 className="section-label" style={{ margin: 0 }}>
                      PDF Preview ({pdfPreview.passages.length} passages)
                    </h3>
                  </div>
                  <div className="passage-list" style={{ maxHeight: "260px" }}>
                    {pdfPreview.passages.map((p) => (
                      <div key={p.id} className="passage-item">
                        <div className="row-wrap" style={{ gap: "6px" }}>
                          <span className="code-chip">S{p.id}</span>
                          {p.page !== null && <span className="code-chip">p.{p.page}</span>}
                        </div>
                        <p className="passage-text">{p.text}</p>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </form>
          )}

          {tab === "manual" && (
            <form className="stack-md" onSubmit={handleCreateFromManual}>
              <label className="field">
                <span className="field-label">Agreed specifications</span>
                <textarea
                  className="textarea"
                  value={manualText}
                  onChange={(e) => setManualText(e.target.value)}
                  placeholder="Table booking requires login. Email confirmations included. Online payments excluded. Budget INR 15000. Delivery by 20 December."
                />
              </label>
              <div className="row-wrap" style={{ justifyContent: "flex-end" }}>
                <button type="submit" className="btn btn-primary" disabled={loading || !manualText.trim()}>
                  {loading ? "Structuring V1…" : "Create V1 draft"}
                </button>
              </div>
            </form>
          )}
        </div>
      </section>

      <aside className="inset-card stack-sm">
        <h3 className="section-label" style={{ margin: 0 }}>How V1 works</h3>
        <ul className="bullet-list">
          <li>Every extracted requirement stays linked to its source passage, page number, or audio clip.</li>
          <li>Questions, tentative requests, and conflicts are held under <strong>Others / Outside agreement</strong>.</li>
          <li>You review and edit the draft first, then freeze V1 as your comparison baseline.</li>
        </ul>
      </aside>
    </div>
  );
}
