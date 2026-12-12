import { useState, type FormEvent, type ReactNode } from "react";
import { FileText, Mic, PenLine, Upload } from "lucide-react";
import {
  ApiError,
  extractPdfPreview,
  type Analysis,
  type Source,
  type SourceInput,
} from "../api";
import { VoiceNoteInput } from "./VoiceNoteInput";

type SourceTab = "voice" | "pdf" | "manual";

interface SourceInputTabsProps {
  tabListAriaLabel: string;
  reusableNote: Analysis | null;
  reuseHeading: string;
  reuseButtonLabel: string;
  voiceDescription: string;
  pdfDescription: string;
  manualDescription: string;
  voiceInputAriaLabel: string;
  voiceIdlePrompt: string;
  manualFieldLabel: string;
  manualPlaceholder: string;
  submitLabel: string;
  submittingLabels: {
    voice: string;
    pdf: string;
    manual: string;
    reuse: string;
  };
  submitIcon?: ReactNode;
  busy: boolean;
  error: string | null;
  onError: (message: string | null) => void;
  extraErrorActions?: ReactNode;
  onSubmit: (input: SourceInput) => Promise<boolean>;
}

export function SourceInputTabs({
  tabListAriaLabel,
  reusableNote,
  reuseHeading,
  reuseButtonLabel,
  voiceDescription,
  pdfDescription,
  manualDescription,
  voiceInputAriaLabel,
  voiceIdlePrompt,
  manualFieldLabel,
  manualPlaceholder,
  submitLabel,
  submittingLabels,
  submitIcon,
  busy,
  error,
  onError,
  extraErrorActions,
  onSubmit,
}: SourceInputTabsProps) {
  const [tab, setTab] = useState<SourceTab>("voice");
  const [voiceFile, setVoiceFile] = useState<File | null>(null);
  const [pdfFile, setPdfFile] = useState<File | null>(null);
  const [pdfPreview, setPdfPreview] = useState<Source | null>(null);
  const [manualText, setManualText] = useState("");
  const [previewBusy, setPreviewBusy] = useState(false);
  const [offerManualFallback, setOfferManualFallback] = useState(false);

  const anyBusy = busy || previewBusy;

  function switchTab(next: SourceTab) {
    setTab(next);
    onError(null);
    setOfferManualFallback(false);
  }

  async function handleVoiceUpload(event: FormEvent) {
    event.preventDefault();
    if (!voiceFile) {
      onError("Select or record a voice note first.");
      return;
    }
    setOfferManualFallback(false);
    if (await onSubmit({ file: voiceFile })) {
      setVoiceFile(null);
    }
  }

  async function handleReuseNote() {
    if (!reusableNote) return;
    setOfferManualFallback(false);
    await onSubmit({ note_id: reusableNote.note_id });
  }

  async function handlePreviewPdf() {
    if (!pdfFile) {
      onError("Select a PDF file first.");
      return;
    }
    setPreviewBusy(true);
    onError(null);
    setOfferManualFallback(false);
    try {
      setPdfPreview(await extractPdfPreview(pdfFile));
    } catch (err) {
      setPdfPreview(null);
      onError(err instanceof ApiError ? err.message : "Could not extract PDF text.");
      setOfferManualFallback(true);
    } finally {
      setPreviewBusy(false);
    }
  }

  async function handlePdfSubmit(event: FormEvent) {
    event.preventDefault();
    if (!pdfFile) {
      onError("Select a PDF file first.");
      return;
    }
    const ok = await onSubmit({ file: pdfFile });
    if (ok) {
      setPdfFile(null);
      setPdfPreview(null);
      setOfferManualFallback(false);
    } else {
      setOfferManualFallback(true);
    }
  }

  async function handleManualSubmit(event: FormEvent) {
    event.preventDefault();
    const trimmed = manualText.trim();
    if (!trimmed) {
      onError("Enter the specifications or change terms first.");
      return;
    }
    setOfferManualFallback(false);
    if (await onSubmit({ text: trimmed })) {
      setManualText("");
    }
  }

  return (
    <div className="stack-md">
      <div className="source-choice-grid" role="tablist" aria-label={tabListAriaLabel}>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "voice"}
          className={`choice-tab${tab === "voice" ? " active" : ""}`}
          onClick={() => switchTab("voice")}
        >
          <span className="choice-tab-title">
            <Mic size={15} aria-hidden="true" />
            Voice note
          </span>
          <span className="choice-tab-desc">{voiceDescription}</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={tab === "pdf"}
          className={`choice-tab${tab === "pdf" ? " active" : ""}`}
          onClick={() => switchTab("pdf")}
        >
          <span className="choice-tab-title">
            <FileText size={15} aria-hidden="true" />
            Contract PDF
          </span>
          <span className="choice-tab-desc">{pdfDescription}</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={tab === "manual"}
          className={`choice-tab${tab === "manual" ? " active" : ""}`}
          onClick={() => switchTab("manual")}
        >
          <span className="choice-tab-title">
            <PenLine size={15} aria-hidden="true" />
            Manual input
          </span>
          <span className="choice-tab-desc">{manualDescription}</span>
        </button>
      </div>

      {error && (
        <div className="alert alert-error" role="alert">
          <span>{error}</span>
          {(offerManualFallback || extraErrorActions) && (
            <div className="row-wrap">
              {extraErrorActions}
              {offerManualFallback && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => switchTab("manual")}
                >
                  Enter manually
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {tab === "voice" && (
        <div className="stack-md">
          {reusableNote && (
            <div className="inset-card row-wrap" style={{ justifyContent: "space-between" }}>
              <div className="stack-sm" style={{ gap: "2px" }}>
                <strong style={{ fontSize: "13.5px" }}>{reuseHeading}</strong>
                <span style={{ fontSize: "12.5px", color: "var(--ink-secondary)" }}>
                  {reusableNote.summary}
                </span>
              </div>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={anyBusy}
                onClick={handleReuseNote}
              >
                {busy ? submittingLabels.reuse : reuseButtonLabel}
              </button>
            </div>
          )}

          <form className="stack-md" onSubmit={handleVoiceUpload}>
            <VoiceNoteInput
              file={voiceFile}
              onFileChange={setVoiceFile}
              inputAriaLabel={voiceInputAriaLabel}
              idlePrompt={voiceIdlePrompt}
              disabled={anyBusy}
            />
            <div className="row-wrap" style={{ justifyContent: "flex-end" }}>
              <button type="submit" className="btn btn-primary" disabled={anyBusy || !voiceFile}>
                {submitIcon}
                {busy ? submittingLabels.voice : submitLabel}
              </button>
            </div>
          </form>
        </div>
      )}

      {tab === "pdf" && (
        <form className="stack-md" onSubmit={handlePdfSubmit}>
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
              disabled={anyBusy}
              onChange={(e) => {
                setPdfFile(e.target.files?.[0] ?? null);
                setPdfPreview(null);
                setOfferManualFallback(false);
              }}
            />
          </label>

          <div className="row-wrap" style={{ justifyContent: "flex-end" }}>
            <button
              type="button"
              className="btn"
              disabled={anyBusy || !pdfFile}
              onClick={handlePreviewPdf}
            >
              {previewBusy ? "Previewing PDF…" : "Preview extracted pages"}
            </button>
            <button type="submit" className="btn btn-primary" disabled={anyBusy || !pdfFile}>
              {submitIcon}
              {busy ? submittingLabels.pdf : submitLabel}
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
        <form className="stack-md" onSubmit={handleManualSubmit}>
          <label className="field">
            <span className="field-label">{manualFieldLabel}</span>
            <textarea
              className="textarea"
              value={manualText}
              disabled={anyBusy}
              onChange={(e) => setManualText(e.target.value)}
              placeholder={manualPlaceholder}
            />
          </label>
          <div className="row-wrap" style={{ justifyContent: "flex-end" }}>
            <button type="submit" className="btn btn-primary" disabled={anyBusy || !manualText.trim()}>
              {submitIcon}
              {busy ? submittingLabels.manual : submitLabel}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
