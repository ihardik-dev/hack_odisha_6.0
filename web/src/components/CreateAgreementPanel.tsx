import { useState } from "react";
import { FolderOpen } from "lucide-react";
import {
  ApiError,
  createAgreement,
  type Agreement,
  type Analysis,
  type SourceInput,
} from "../api";
import { SourceInputTabs } from "./SourceInputTabs";

interface CreateAgreementPanelProps {
  existingNote: Analysis | null;
  onCreated: (agreement: Agreement) => void;
  onOpenSaved?: () => void;
}

export function CreateAgreementPanel({
  existingNote,
  onCreated,
  onOpenSaved,
}: CreateAgreementPanelProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(input: SourceInput): Promise<boolean> {
    setLoading(true);
    setError(null);
    try {
      onCreated(await createAgreement(input));
      return true;
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not create agreement draft.");
      return false;
    } finally {
      setLoading(false);
    }
  }

  return (
    <div>
      {onOpenSaved && (
        <div style={{ marginBottom: "12px" }}>
          <button
            type="button"
            className="btn"
            style={{ fontSize: "17px", fontWeight: 700, padding: "12px 18px", letterSpacing: "-0.02em" }}
            onClick={onOpenSaved}
          >
            <FolderOpen size={20} aria-hidden="true" />
            Saved agreements
          </button>
        </div>
      )}
      <div className="workspace-grid">
        <section className="card">
        <div className="card-header">
          <div>
            <h2 className="page-title">Create an agreement</h2>
            <p className="page-subtitle">
              Start V1 from a voice note, contract PDF, or typed specifications. You can edit every clause before confirming the baseline.
            </p>
          </div>
        </div>

        <div className="card-body">
          <SourceInputTabs
            tabListAriaLabel="Agreement source"
            reusableNote={existingNote}
            reuseHeading="Reuse current session recording"
            reuseButtonLabel="Use this voice note"
            voiceDescription="Upload, record, or reuse conversation note"
            pdfDescription="Extract text with page references"
            manualDescription="Type or paste agreed specifications"
            voiceInputAriaLabel="Agreement audio file"
            voiceIdlePrompt="Upload or record a voice note (WAV, MP3, M4A, WebM)"
            manualFieldLabel="Agreed specifications"
            manualPlaceholder="Table booking requires login. Email confirmations included. Online payments excluded. Budget INR 15000. Delivery by 20 December."
            submitLabel="Create V1 draft"
            submittingLabels={{
              voice: "Transcribing & extracting V1…",
              pdf: "Extracting V1…",
              manual: "Structuring V1…",
              reuse: "Extracting V1…",
            }}
            busy={loading}
            error={error}
            onError={setError}
            onSubmit={handleSubmit}
          />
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
    </div>
  );
}
