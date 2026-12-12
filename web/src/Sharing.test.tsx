import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import type {
  Agreement,
  AgreementVersion,
  Comparison,
  ProposedAgreement,
  ShareLinkResponse,
  VersionHistory,
} from "./api";

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const v1Agreement: Agreement = {
  id: "agr-share",
  version: 1,
  revision: 1,
  status: "draft",
  source: {
    kind: "manual",
    note_id: null,
    transcript: null,
    passages: [
      { id: 1, text: "Table booking requires login.", page: null, start_ms: null, end_ms: null },
      { id: 2, text: "Online payments excluded.", page: null, start_ms: null, end_ms: null },
    ],
  },
  terms: [
    { id: "R1", kind: "included", text: "Table booking requires login", source_ids: [1], edited: false },
    { id: "R2", kind: "excluded", text: "Online payments", source_ids: [2], edited: false },
  ],
  outside_agreement: [],
};

const compV2: Comparison = {
  agreement_id: "agr-share",
  base_version: 1,
  revision: 1,
  audio_url: "/api/notes/note-v2/audio",
  note: {
    kind: "voice",
    note_id: "note-v2",
    transcript: null,
    passages: [
      { id: 1, text: "Guest booking without login.", page: null, start_ms: 0, end_ms: 3000 },
      { id: 2, text: "Razorpay ka kitna lagega?", page: null, start_ms: 3000, end_ms: 6000 },
    ],
  },
  rows: [
    {
      id: "R1",
      operation: "modify",
      before: v1Agreement.terms[0],
      after: { id: "R1", kind: "included", text: "Guest booking without login", source_ids: [1], edited: false },
      source_ids: [1],
      review: "pending",
    },
    {
      id: "R2",
      operation: "unchanged",
      before: v1Agreement.terms[1],
      after: v1Agreement.terms[1],
      source_ids: [],
      review: null,
    },
  ],
  outside_agreement: [
    { operation: "question", target_id: "R2", kind: "outside", text: "Razorpay pricing enquiry", source_ids: [2] },
  ],
};

const draftV2: ProposedAgreement = {
  agreement_id: "agr-share",
  version: 2,
  revision: 1,
  status: "draft",
  note_id: "note-v2",
  terms: [
    { id: "R1", kind: "included", text: "Guest booking without login", source_ids: [1], edited: false, source: "note" },
    { id: "R2", kind: "excluded", text: "Online payments", source_ids: [2], edited: false, source: "baseline" },
  ],
};

describe("ScopeDiff Phase 6A (Part 3)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    window.history.pushState({}, "", "/");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    window.history.pushState({}, "", "/");
  });

  it("manages versions, PDF links, sanitized client share view, link approval, and V2->V3 progression", async () => {
    const user = userEvent.setup();
    let v2Approved = false;
    let hasComparison = false;

    const v1View: AgreementVersion = {
      agreement_id: "agr-share",
      version: 1,
      revision: 1,
      status: "confirmed",
      label: "V1 Confirmed Baseline (Not Client Approved)",
      terms: [
        { id: "R1", kind: "included", text: "Table booking requires login", edited: false },
        { id: "R2", kind: "excluded", text: "Online payments", edited: false },
      ],
      approval: null,
      created_at: "2026-12-12T10:00:00Z",
    };

    const v2DraftView: AgreementVersion = {
      agreement_id: "agr-share",
      version: 2,
      revision: 1,
      status: "draft",
      label: "V2 Draft (Not Approved)",
      terms: [
        { id: "R1", kind: "included", text: "Guest booking without login", edited: false },
        { id: "R2", kind: "excluded", text: "Online payments", edited: false },
      ],
      approval: null,
      created_at: null,
    };

    const v2ApprovedView: AgreementVersion = {
      ...v2DraftView,
      status: "approved",
      label: "V2 Approved",
      approval: {
        version: 2,
        decision: "approved",
        channel: "link",
        recorded_at: "2026-12-12T10:15:00Z",
        verification_note: "Approved via share link without login; link clicker identity is not verified.",
      },
      created_at: "2026-12-12T10:15:00Z",
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/contracts/create") {
        return jsonResponse(v1Agreement);
      }
      if (url === "/api/contracts/agr-share/confirm") {
        return jsonResponse({ ...v1Agreement, status: "confirmed" });
      }
      if (url === "/api/contracts/agr-share/compare") {
        hasComparison = true;
        return jsonResponse(compV2);
      }
      if (url === "/api/contracts/agr-share/diff") {
        return hasComparison
          ? jsonResponse(compV2)
          : jsonResponse({ detail: "Compare a voice note first." }, 404);
      }
      if (url === "/api/contracts/agr-share/draft") {
        if (v2Approved) {
          return jsonResponse({ detail: "No unapproved draft exists." }, 409);
        }
        return hasComparison
          ? jsonResponse(draftV2)
          : jsonResponse({ detail: "Compare a voice note first." }, 404);
      }
      if (url === "/api/contracts/agr-share/versions") {
        const hist: VersionHistory = v2Approved
          ? {
              agreement_id: "agr-share",
              current_baseline_version: 2,
              latest_approved_version: 2,
              versions: [v1View, v2ApprovedView],
              approvals: [v2ApprovedView.approval!],
            }
          : {
              agreement_id: "agr-share",
              current_baseline_version: 1,
              latest_approved_version: null,
              versions: hasComparison ? [v1View, v2DraftView] : [v1View],
              approvals: [],
            };
        return jsonResponse(hist);
      }
      if (url === "/api/contracts/agr-share/share" && init?.method === "POST") {
        const res: ShareLinkResponse = {
          token: "tok-v2",
          share_url: "/api/share/tok-v2",
          pdf_url: "/api/share/tok-v2/pdf",
          approve_url: "/api/share/tok-v2/approve",
          superseded: false,
          version_view: v2Approved ? v2ApprovedView : v2DraftView,
        };
        return jsonResponse(res);
      }
      if (url === "/api/share/tok-v2" && !init?.method) {
        return jsonResponse({
          token: "tok-v2",
          share_url: "/api/share/tok-v2",
          pdf_url: "/api/share/tok-v2/pdf",
          approve_url: "/api/share/tok-v2/approve",
          superseded: false,
          version_view: v2Approved ? v2ApprovedView : v2DraftView,
        });
      }
      if (url === "/api/share/tok-v2/approve" && init?.method === "POST") {
        v2Approved = true;
        return jsonResponse(v2ApprovedView);
      }
      return jsonResponse({ detail: "Not found" }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<App />);
    await user.click(screen.getByRole("tab", { name: /^Create an agreement/i }));
    await user.click(screen.getByRole("tab", { name: /^Manual input/i }));
    await user.type(screen.getByLabelText("Agreed specifications"), "Table booking requires login.");
    await user.click(screen.getByRole("button", { name: /Create V1 draft/i }));

    await user.click(await screen.findByRole("button", { name: /Confirm V1 baseline/i }));
    await user.click(await screen.findByRole("button", { name: /Compare update/i }));
    const wav = new File([new Uint8Array([1, 2])], "note2.wav", { type: "audio/wav" });
    await user.upload(screen.getByLabelText("Comparison audio file"), wav);
    await user.click(screen.getByRole("button", { name: /Compare with baseline/i }));

    await user.click(await screen.findByRole("button", { name: /Share, PDF & Approve/i }));
    expect(await screen.findByText("Version History")).toBeInTheDocument();

    // PDF link targets V2 cleanly & no approvals yet
    const pdfLink = screen.getByRole("link", { name: /Download PDF/i });
    expect(pdfLink).toHaveAttribute("href", "/api/contracts/agr-share/pdf?version=2");
    expect(screen.getByText(/No client approvals recorded yet/i)).toBeInTheDocument();

    // Generate share link & open client view
    await user.click(screen.getByRole("button", { name: /Share V2/i }));
    const urlInput = await screen.findByLabelText("Share URL");
    expect(urlInput).toHaveValue(`${window.location.origin}/share/tok-v2`);

    await user.click(screen.getByRole("button", { name: /Open client view/i }));
    expect(await screen.findByText(/· Shared Agreement/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Download PDF/i })).toHaveAttribute("href", "/api/share/tok-v2/pdf");
    // Privacy check: zero outside chatter or audio player in client view
    expect(screen.queryByText(/Razorpay/i)).not.toBeInTheDocument();
    expect(document.querySelector("audio")).toBeNull();

    // Client approves V2 via share link
    await user.click(screen.getByRole("button", { name: /Approve V2/i }));
    expect(await screen.findByText(/Client decision: approved \(V2\)/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Approve V2/i })).not.toBeInTheDocument();

    // Return to workspace: topbar shows V2 Approved, V1 has no Approve button, Compare tab targets V2->V3
    await user.click(screen.getByRole("button", { name: /Back to workspace/i }));
    expect((await screen.findAllByText("V2 Approved")).length).toBeGreaterThan(0);
    expect(screen.getByText("via link")).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: /^V1\s+Baseline/i }));
    expect(screen.getByText("Table booking requires login")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Approve V1/i })).not.toBeInTheDocument();

    // Baseline (V1) tab banner should now target V2 -> V3
    await user.click(screen.getByRole("tab", { name: /Baseline \(V1\)/i }));
    expect(await screen.findByText(/against V2 to generate V3/i)).toBeInTheDocument();

    // Switching to Compare tab is now ready to compare against V2 for V3
    await user.click(screen.getByRole("tab", { name: /Compare & V3 Draft/i }));
    expect(await screen.findByText(/Compare an update against V2/i)).toBeInTheDocument();
  });

  it("renders direct /share/:token entry cleanly for superseded links and 404 tokens", async () => {
    window.history.pushState({}, "", "/share/tok-stale");
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/share/tok-stale") {
        return jsonResponse({
          token: "tok-stale",
          share_url: "/api/share/tok-stale",
          pdf_url: "/api/share/tok-stale/pdf",
          approve_url: "/api/share/tok-stale/approve",
          superseded: true,
          version_view: {
            agreement_id: "agr-1",
            version: 2,
            revision: 1,
            status: "draft",
            label: "V2 Draft (Not Approved)",
            terms: [{ id: "R1", kind: "included", text: "Table booking", edited: false }],
            approval: null,
            created_at: null,
          },
        });
      }
      return jsonResponse({ detail: "Share link not found or expired." }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);

    const { unmount } = render(<App />);
    expect(await screen.findByText(/This snapshot is outdated/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Approve/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Back to workspace/i })).not.toBeInTheDocument();
    unmount();

    window.history.pushState({}, "", "/share/tok-missing");
    render(<App />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/Share link not found/i);
  });

  it("handles direct V1 approval unlocking Compare and surfaces 409 approval conflicts", async () => {
    const user = userEvent.setup();
    let v1Approved = false;
    let conflictOnApprove = true;

    const v1Draft: AgreementVersion = {
      agreement_id: "agr-share",
      version: 1,
      revision: 1,
      status: "draft",
      label: "V1 Draft (Not Approved)",
      terms: [{ id: "R1", kind: "included", text: "Table booking requires login", edited: false }],
      approval: null,
      created_at: null,
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/contracts/create") {
        return jsonResponse(v1Agreement);
      }
      if (url === "/api/contracts/agr-share/versions") {
        return jsonResponse({
          agreement_id: "agr-share",
          current_baseline_version: v1Approved ? 1 : null,
          latest_approved_version: v1Approved ? 1 : null,
          versions: [
            v1Approved
              ? {
                  ...v1Draft,
                  status: "approved",
                  label: "V1 Approved",
                  approval: {
                    version: 1,
                    decision: "approved",
                    channel: "direct",
                    recorded_at: "2026-12-12T11:00:00Z",
                    verification_note: "Recorded without login; approver identity is not verified.",
                  },
                }
              : v1Draft,
          ],
          approvals: v1Approved
            ? [
                {
                  version: 1,
                  decision: "approved",
                  channel: "direct",
                  recorded_at: "2026-12-12T11:00:00Z",
                  verification_note: "Recorded without login; approver identity is not verified.",
                },
              ]
            : [],
        });
      }
      if (url === "/api/contracts/agr-share/approve" && init?.method === "POST") {
        if (conflictOnApprove) {
          conflictOnApprove = false;
          return jsonResponse({ detail: "The draft changed. Reload the latest version before approving." }, 409);
        }
        v1Approved = true;
        return jsonResponse({
          ...v1Draft,
          status: "approved",
          label: "V1 Approved",
          approval: {
            version: 1,
            decision: "approved",
            channel: "direct",
            recorded_at: "2026-12-12T11:00:00Z",
            verification_note: "Recorded without login; approver identity is not verified.",
          },
        });
      }
      return jsonResponse({ detail: "Not found" }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<App />);
    await user.click(screen.getByRole("tab", { name: /^Create an agreement/i }));
    await user.click(screen.getByRole("tab", { name: /^Manual input/i }));
    await user.type(screen.getByLabelText("Agreed specifications"), "Table booking.");
    await user.click(screen.getByRole("button", { name: /Create V1 draft/i }));

    await user.click(await screen.findByRole("tab", { name: /Versions, Share & PDF/i }));
    await user.click(await screen.findByRole("button", { name: /Approve V1/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/draft changed/i);

    await user.click(screen.getByRole("button", { name: /Approve V1/i }));
    await waitFor(() => expect(screen.getAllByText("V1 Approved").length).toBeGreaterThan(0));
    expect(screen.getByRole("tab", { name: /Compare & V2 Draft/i })).toBeInTheDocument();
  });

  it("displays GitHub-commit-style changes vs previous version even after approval, plus unchanged toggle and zero-diff state", async () => {
    const user = userEvent.setup();

    const v1Approved: AgreementVersion = {
      agreement_id: "agr-hist",
      version: 1,
      revision: 1,
      status: "approved",
      label: "V1 Approved",
      terms: [
        { id: "R1", kind: "included", text: "Table booking included", edited: false },
        { id: "R2", kind: "excluded", text: "Online payments excluded", edited: false },
        { id: "R3", kind: "financial", text: "Old retainer INR 5000", edited: false },
      ],
      approval: {
        version: 1,
        decision: "approved",
        channel: "direct",
        recorded_at: "2026-12-12T10:00:00Z",
        verification_note: "Recorded without login; approver identity is not verified.",
      },
      created_at: "2026-12-12T10:00:00Z",
      changes: {
        previous_version: null,
        added_count: 3,
        modified_count: 0,
        removed_count: 0,
        unchanged_count: 0,
        rows: [
          { id: "R1", operation: "add", before: null, after: { id: "R1", kind: "included", text: "Table booking included", edited: false } },
          { id: "R2", operation: "add", before: null, after: { id: "R2", kind: "excluded", text: "Online payments excluded", edited: false } },
          { id: "R3", operation: "add", before: null, after: { id: "R3", kind: "financial", text: "Old retainer INR 5000", edited: false } },
        ],
      },
    };

    const v2Approved: AgreementVersion = {
      agreement_id: "agr-hist",
      version: 2,
      revision: 2,
      status: "approved",
      label: "V2 Approved",
      terms: [
        { id: "R1", kind: "included", text: "Table booking included", edited: false },
        { id: "R2", kind: "included", text: "UPI payments enabled", edited: true },
        { id: "R4", kind: "deadline", text: "Delivery Jan 20", edited: false },
      ],
      approval: {
        version: 2,
        decision: "approved",
        channel: "link",
        recorded_at: "2026-12-12T12:00:00Z",
        verification_note: "Approved via share link without login; link clicker identity is not verified.",
      },
      created_at: "2026-12-12T12:00:00Z",
      changes: {
        previous_version: 1,
        added_count: 1,
        modified_count: 1,
        removed_count: 1,
        unchanged_count: 1,
        rows: [
          { id: "R1", operation: "unchanged", before: v1Approved.terms[0], after: v1Approved.terms[0] },
          { id: "R2", operation: "modify", before: v1Approved.terms[1], after: { id: "R2", kind: "included", text: "UPI payments enabled", edited: true } },
          { id: "R4", operation: "add", before: null, after: { id: "R4", kind: "deadline", text: "Delivery Jan 20", edited: false } },
          { id: "R3", operation: "remove", before: v1Approved.terms[2], after: null },
        ],
      },
    };

    const v3ApprovedEmptyDiff: AgreementVersion = {
      ...v2Approved,
      version: 3,
      revision: 1,
      label: "V3 Approved",
      changes: {
        previous_version: 2,
        added_count: 0,
        modified_count: 0,
        removed_count: 0,
        unchanged_count: 3,
        rows: v2Approved.terms.map((t) => ({ id: t.id, operation: "unchanged", before: t, after: t })),
      },
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/contracts/create") {
        return jsonResponse({
          id: "agr-hist",
          version: 1,
          revision: 1,
          status: "confirmed",
          source: { kind: "manual", note_id: null, transcript: null, passages: [{ id: 1, text: "Table booking", page: null, start_ms: null, end_ms: null }] },
          terms: [{ id: "R1", kind: "included", text: "Table booking included", source_ids: [1], edited: false }],
          outside_agreement: [],
        });
      }
      if (url === "/api/contracts/agr-hist/versions") {
        return jsonResponse({
          agreement_id: "agr-hist",
          current_baseline_version: 3,
          latest_approved_version: 3,
          versions: [v1Approved, v2Approved, v3ApprovedEmptyDiff],
          approvals: [v1Approved.approval!, v2Approved.approval!, v3ApprovedEmptyDiff.approval!],
          sources: {
            "1": {
              version: 1,
              source: {
                kind: "pdf",
                note_id: null,
                transcript: null,
                passages: [
                  { id: 1, text: "V1 PDF baseline terms on page 1.", page: 1, start_ms: null, end_ms: null },
                ],
              },
              term_source_ids: { R1: [1], R2: [1], R3: [1] },
            },
            "2": {
              version: 2,
              source: {
                kind: "voice",
                note_id: "note-v2-src",
                transcript: {
                  note_id: "note-v2-src",
                  transcript: "Enable UPI payments and deliver Jan 20.",
                  duration_ms: 4000,
                  format: "transliterate",
                  playback: "Timed segments",
                  segments: [{ start_ms: 0, end_ms: 4000, text: "Enable UPI payments and deliver Jan 20." }],
                  english_translation: "Enable UPI payments and deliver Jan 20.",
                },
                passages: [
                  { id: 1, text: "Enable UPI payments and deliver Jan 20.", page: null, start_ms: 0, end_ms: 4000 },
                ],
              },
              term_source_ids: { R2: [1], R4: [1] },
            },
          },
        });
      }
      if (url === "/api/contracts/agr-hist/diff" || url === "/api/contracts/agr-hist/draft") {
        return jsonResponse({ detail: "No draft" }, 404);
      }
      return jsonResponse({ detail: "Not found" }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<App />);
    await user.click(screen.getByRole("tab", { name: /^Create an agreement/i }));
    await user.click(screen.getByRole("tab", { name: /^Manual input/i }));
    await user.type(screen.getByLabelText("Agreed specifications"), "Table booking");
    await user.click(screen.getByRole("button", { name: /Create V1 draft/i }));

    await user.click(await screen.findByRole("tab", { name: /Versions, Share & PDF/i }));
    expect(await screen.findByText("Version History")).toBeInTheDocument();

    // Version chip for V2 shows compact delta badges even though V2 is approved
    const v2Chip = screen.getByRole("tab", { name: /^V2\s+Approved/i });
    expect(v2Chip).toHaveTextContent("+1");
    expect(v2Chip).toHaveTextContent("~1");
    expect(v2Chip).toHaveTextContent("−1");

    // V3 selected last -> shows 0 changes vs V2 cleanly
    expect(await screen.findByText(/No clause edits, additions, or removals compared to V2/i)).toBeInTheDocument();

    // Selecting V2 Approved immediately opens Changes vs V1 (3) with +, -, and kind-change badge + V2 Voice source rail
    await user.click(v2Chip);
    expect(await screen.findByRole("tab", { name: /Changes vs V1 \(3\)/i })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("+1 added")).toBeInTheDocument();
    expect(screen.getByText("~1 modified")).toBeInTheDocument();
    expect(screen.getByText("−1 removed")).toBeInTheDocument();
    expect(screen.getByText("excluded → included")).toBeInTheDocument();
    expect(screen.getByText("Online payments excluded")).toBeInTheDocument();
    expect(screen.getByText("UPI payments enabled")).toBeInTheDocument();
    expect(screen.getByText("Old retainer INR 5000")).toBeInTheDocument();
    expect(screen.getByText("Delivery Jan 20")).toBeInTheDocument();
    expect(screen.getByText("V2 Source Voice Note")).toBeInTheDocument();
    expect(screen.getByText("Enable UPI payments and deliver Jan 20.")).toBeInTheDocument();

    // Clicking source chip highlights V2 source passage
    const s1Chips = screen.getAllByRole("button", { name: "S1" });
    await user.click(s1Chips[0]);
    expect(document.querySelector('[data-passage-id="1"]')).toHaveClass("highlighted");

    // Unchanged R1 clause is hidden initially until toggled open
    expect(screen.queryByText("Table booking included")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Show 1 unchanged/i }));
    expect(screen.getByText("Table booking included")).toBeInTheDocument();

    // Can still switch cleanly to Full Document view
    await user.click(screen.getByRole("tab", { name: /Full Document \(3\)/i }));
    expect(screen.getByText("Included Scope")).toBeInTheDocument();
    expect(screen.getByText("Deadlines")).toBeInTheDocument();

    // Switching to V1 Approved shows V1 PDF source passages
    await user.click(screen.getByRole("tab", { name: /^V1\s+Approved/i }));
    expect(await screen.findByText("V1 Source PDF")).toBeInTheDocument();
    expect(screen.getByText("V1 PDF baseline terms on page 1.")).toBeInTheDocument();
  });
});
