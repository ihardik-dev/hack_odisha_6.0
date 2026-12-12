export type OutputFormat = "transliterate" | "codemix";
export type PlaybackKind = "Full note" | "Timed segments";
export type TermKind = "included" | "excluded" | "financial" | "deadline" | "condition" | "outside";

export const CLAUSE_GROUPS: Array<{ kind: Exclude<TermKind, "outside">; title: string }> = [
  { kind: "included", title: "Included Scope" },
  { kind: "excluded", title: "Excluded from Scope" },
  { kind: "financial", title: "Financial Terms" },
  { kind: "deadline", title: "Deadlines" },
  { kind: "condition", title: "Conditions" },
];

export interface Segment {
  start_ms: number;
  end_ms: number;
  text: string;
}

export interface Transcript {
  transcript: string;
  duration_ms: number;
  format: OutputFormat;
  playback: PlaybackKind;
  segments: Segment[];
}

export interface Analysis extends Transcript {
  note_id: string;
  english_translation: string;
  summary: string;
  decisions: string[];
  action_items: string[];
  questions: string[];
  unresolved_points: string[];
}

export interface Passage {
  id: number;
  text: string;
  page: number | null;
  start_ms: number | null;
  end_ms: number | null;
}

export interface Source {
  kind: "manual" | "pdf" | "voice";
  passages: Passage[];
  note_id: string | null;
  transcript: Transcript | null;
}

export interface Term {
  id: string;
  kind: TermKind;
  text: string;
  source_ids: number[];
  edited: boolean;
}

export interface Agreement {
  id: string;
  version: number;
  revision: number;
  status: "draft" | "confirmed";
  source: Source;
  terms: Term[];
  outside_agreement: Term[];
}

export interface EditInput {
  id?: string | null;
  kind: TermKind;
  text: string;
  source_ids: number[];
}

export interface ReviewPayload {
  revision: number;
  upsert: EditInput[];
  remove: string[];
}

export type FindingOperation =
  | "add"
  | "modify"
  | "include"
  | "remove"
  | "unchanged"
  | "question"
  | "deferred"
  | "conditional"
  | "contradiction"
  | "ambiguous"
  | "unrelated";

export type DiffOperation = "add" | "modify" | "remove" | "unchanged";
export type DiffReviewState = "pending" | "accepted" | "dismissed" | "needs_confirmation";

export interface OutsideFinding {
  operation: FindingOperation;
  target_id: string | null;
  kind: TermKind;
  text: string;
  source_ids: number[];
}

export interface DiffRow {
  id: string;
  operation: DiffOperation;
  before: Term | null;
  after: Term | null;
  source_ids: number[];
  review: DiffReviewState | null;
}

export interface Comparison {
  agreement_id: string;
  base_version: number;
  revision: number;
  note: Source;
  audio_url: string;
  rows: DiffRow[];
  outside_agreement: OutsideFinding[];
}

export interface DraftTerm extends Term {
  source: "baseline" | "note";
}

export interface ProposedAgreement {
  agreement_id: string;
  version: number;
  revision: number;
  status: "draft";
  note_id: string | null;
  terms: DraftTerm[];
}

export interface DiffDecision {
  id: string;
  action: "accept" | "edit" | "dismiss";
  text?: string;
  kind?: Exclude<TermKind, "outside">;
}

export interface DiffReviewPayload {
  revision: number;
  changes: DiffDecision[];
}

export interface SharedTerm {
  id: string;
  kind: Exclude<TermKind, "outside">;
  text: string;
  edited: boolean;
}

export interface ApprovalInfo {
  version: number;
  decision: string;
  channel: "direct" | "link";
  recorded_at: string | null;
  verification_note: string;
}

export interface VersionDiffRow {
  id: string;
  operation: DiffOperation;
  before: SharedTerm | null;
  after: SharedTerm | null;
}

export interface VersionChanges {
  previous_version: number | null;
  added_count: number;
  modified_count: number;
  removed_count: number;
  unchanged_count: number;
  rows: VersionDiffRow[];
}

export interface AgreementVersion {
  agreement_id: string;
  version: number;
  revision: number;
  status: "draft" | "confirmed" | "approved";
  label: string;
  terms: SharedTerm[];
  approval: ApprovalInfo | null;
  created_at: string | null;
  changes?: VersionChanges | null;
}

export interface VersionSourceInfo {
  version: number;
  source: Source;
  term_source_ids: Record<string, number[]>;
}

export interface VersionHistory {
  agreement_id: string;
  current_baseline_version: number | null;
  latest_approved_version: number | null;
  versions: AgreementVersion[];
  approvals: ApprovalInfo[];
  sources?: Record<string, VersionSourceInfo>;
}

export interface ShareLinkResponse {
  token: string;
  share_url: string;
  pdf_url: string;
  approve_url: string;
  superseded: boolean;
  version_view: AgreementVersion;
}

export interface SpokenCitation {
  kind: "spoken";
  note_id: string;
  passage_id: number;
  quote: string;
  audio_url: string;
  playback: PlaybackKind;
  start_ms: number | null;
  end_ms: number | null;
}

export interface DocumentCitation {
  kind: "source";
  source_kind: "pdf" | "manual";
  passage_id: number;
  quote: string;
  page: number | null;
}

export interface VersionCitation {
  kind: "version";
  version: number;
  status: "draft" | "confirmed" | "approved";
  term_id: string;
  term_kind: TermKind;
  text: string;
}

export interface ApprovalCitation {
  kind: "approval";
  version: number | null;
  decision: string;
  recorded_at: string | null;
  summary: string;
}

export type AskCitation =
  | SpokenCitation
  | DocumentCitation
  | VersionCitation
  | ApprovalCitation;

export interface AskResponse {
  mode: "conversation" | "agreement";
  question: string;
  answer: string;
  spoken_summary: string | null;
  approval_status: string;
  missing_evidence: string | null;
  citations: AskCitation[];
}

export class ApiError extends Error {
  status: number;
  noteId?: string;

  constructor(status: number, message: string, noteId?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.noteId = noteId;
  }
}

function extractError(payload: unknown, status: number): { message: string; noteId?: string } {
  if (payload && typeof payload === "object" && "detail" in payload) {
    const detail = (payload as { detail: unknown }).detail;
    if (typeof detail === "string" && detail.trim()) {
      return { message: detail };
    }
    if (detail && typeof detail === "object" && !Array.isArray(detail)) {
      const obj = detail as { message?: unknown; note_id?: unknown };
      if (typeof obj.message === "string" && obj.message.trim()) {
        return {
          message: obj.message,
          noteId: typeof obj.note_id === "string" ? obj.note_id : undefined,
        };
      }
    }
    if (Array.isArray(detail) && detail.length > 0) {
      const first = detail[0] as { msg?: unknown };
      if (typeof first?.msg === "string") {
        return { message: first.msg };
      }
    }
  }
  return { message: `Request failed (${status}).` };
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch {
    throw new ApiError(0, "Could not reach the ScopeDiff server. Make sure the API is running.");
  }

  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }

  if (!response.ok) {
    const { message, noteId } = extractError(body, response.status);
    throw new ApiError(response.status, message, noteId);
  }
  return body as T;
}

export function noteAudioUrl(noteId: string): string {
  return `/api/notes/${encodeURIComponent(noteId)}/audio`;
}

export async function analyzeNote(
  file: File,
  style: OutputFormat,
  timed: boolean,
): Promise<Analysis> {
  const form = new FormData();
  form.append("file", file);
  const params = new URLSearchParams({ style, timed: String(timed) });
  return requestJson<Analysis>(`/api/analyze?${params.toString()}`, {
    method: "POST",
    body: form,
  });
}

export async function extractPdfPreview(file: File): Promise<Source> {
  const form = new FormData();
  form.append("file", file);
  return requestJson<Source>("/api/contracts/extract", {
    method: "POST",
    body: form,
  });
}

export type SourceInput = { file: File } | { text: string } | { note_id: string };

function buildSourceFormData(input: SourceInput): FormData {
  const form = new FormData();
  if ("file" in input) {
    form.append("file", input.file);
  } else if ("note_id" in input) {
    form.append("note_id", input.note_id);
  } else {
    form.append("text", input.text);
  }
  return form;
}

export interface AgreementSummary {
  id: string;
  status: Agreement["status"];
  version: number;
  latest_version: number;
  approved_version: number | null;
  source_kind: Source["kind"];
  preview: string;
  term_count: number;
  updated_at: string | null;
}

export async function listAgreements(limit = 50): Promise<AgreementSummary[]> {
  return requestJson<AgreementSummary[]>(`/api/contracts?limit=${limit}`);
}

export async function deleteAgreement(agreementId: string): Promise<void> {
  await requestJson<void>(`/api/contracts/${encodeURIComponent(agreementId)}`, {
    method: "DELETE",
  });
}

export async function createAgreement(input: SourceInput): Promise<Agreement> {
  return requestJson<Agreement>("/api/contracts/create", {
    method: "POST",
    body: buildSourceFormData(input),
  });
}

export async function getAgreement(agreementId: string): Promise<Agreement> {
  return requestJson<Agreement>(`/api/contracts/${encodeURIComponent(agreementId)}`);
}

export async function patchAgreement(agreementId: string, review: ReviewPayload): Promise<Agreement> {
  return requestJson<Agreement>(`/api/contracts/${encodeURIComponent(agreementId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(review),
  });
}

export async function confirmBaseline(agreementId: string, revision: number): Promise<Agreement> {
  return requestJson<Agreement>(`/api/contracts/${encodeURIComponent(agreementId)}/confirm`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ revision }),
  });
}

export async function compareNote(
  agreementId: string,
  input: SourceInput & { replace_revision?: number },
): Promise<Comparison> {
  const form = buildSourceFormData(input);
  if (input.replace_revision !== undefined) {
    form.append("replace_revision", String(input.replace_revision));
  }
  return requestJson<Comparison>(`/api/contracts/${encodeURIComponent(agreementId)}/compare`, {
    method: "POST",
    body: form,
  });
}

export async function getDiff(agreementId: string): Promise<Comparison> {
  return requestJson<Comparison>(`/api/contracts/${encodeURIComponent(agreementId)}/diff`);
}

export async function patchDiff(
  agreementId: string,
  review: DiffReviewPayload,
): Promise<Comparison> {
  return requestJson<Comparison>(`/api/contracts/${encodeURIComponent(agreementId)}/diff`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(review),
  });
}

export async function getProposedDraft(agreementId: string): Promise<ProposedAgreement> {
  return requestJson<ProposedAgreement>(`/api/contracts/${encodeURIComponent(agreementId)}/draft`);
}

export async function listVersions(agreementId: string): Promise<VersionHistory> {
  return requestJson<VersionHistory>(`/api/contracts/${encodeURIComponent(agreementId)}/versions`);
}

export async function approveContract(
  agreementId: string,
  version: number,
  revision: number,
): Promise<AgreementVersion> {
  return requestJson<AgreementVersion>(`/api/contracts/${encodeURIComponent(agreementId)}/approve`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ version, revision, decision: "approved" }),
  });
}

export function contractPdfUrl(agreementId: string, version?: number): string {
  const base = `/api/contracts/${encodeURIComponent(agreementId)}/pdf`;
  return version !== undefined ? `${base}?version=${version}` : base;
}

export async function createShareLink(
  agreementId: string,
  version?: number,
): Promise<ShareLinkResponse> {
  return requestJson<ShareLinkResponse>(`/api/contracts/${encodeURIComponent(agreementId)}/share`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(version !== undefined ? { version } : {}),
  });
}

export async function getShareLink(token: string): Promise<ShareLinkResponse> {
  return requestJson<ShareLinkResponse>(`/api/share/${encodeURIComponent(token)}`);
}

export function sharePdfUrl(token: string): string {
  return `/api/share/${encodeURIComponent(token)}/pdf`;
}

export async function approveShareLink(token: string): Promise<AgreementVersion> {
  return requestJson<AgreementVersion>(`/api/share/${encodeURIComponent(token)}/approve`, {
    method: "POST",
  });
}

export async function askAi(
  mode: "conversation" | "agreement",
  id: string,
  question: string,
): Promise<AskResponse> {
  const path =
    mode === "conversation"
      ? `/api/notes/${encodeURIComponent(id)}/ask`
      : `/api/contracts/${encodeURIComponent(id)}/ask`;
  return requestJson<AskResponse>(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ question }),
  });
}
