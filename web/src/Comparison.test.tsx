import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import type { Agreement, Comparison, ProposedAgreement } from "./api";

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const baseAgreement: Agreement = {
  id: "agr-cafe",
  version: 1,
  revision: 1,
  status: "draft",
  source: {
    kind: "manual",
    note_id: null,
    transcript: null,
    passages: [
      { id: 1, text: "Table booking requires login. Email confirmations included.", page: null, start_ms: null, end_ms: null },
      { id: 2, text: "Online payments are excluded.", page: null, start_ms: null, end_ms: null },
    ],
  },
  terms: [
    { id: "R1", kind: "included", text: "Table booking", source_ids: [1], edited: false },
    { id: "R2", kind: "included", text: "Mandatory login", source_ids: [1], edited: false },
    { id: "R3", kind: "included", text: "Email confirmations", source_ids: [1], edited: false },
    { id: "R4", kind: "excluded", text: "Online payments", source_ids: [2], edited: false },
  ],
  outside_agreement: [],
};

function makeComparison(revision = 1): Comparison {
  return {
    agreement_id: "agr-cafe",
    base_version: 1,
    revision,
    audio_url: "/api/notes/note-2/audio",
    note: {
      kind: "voice",
      note_id: "note-2",
      transcript: {
        transcript: "Guest booking please. Remove email. Add WhatsApp. Razorpay kitna lagega?",
        duration_ms: 10000,
        format: "transliterate",
        playback: "Timed segments",
        segments: [
          { start_ms: 0, end_ms: 3000, text: "Guest booking please." },
          { start_ms: 3000, end_ms: 6000, text: "Remove email. Add WhatsApp." },
          { start_ms: 6000, end_ms: 9000, text: "Razorpay kitna lagega?" },
        ],
      },
      passages: [
        { id: 1, text: "Guest booking please.", page: null, start_ms: 0, end_ms: 3000 },
        { id: 2, text: "Remove email. Add WhatsApp.", page: null, start_ms: 3000, end_ms: 6000 },
        { id: 3, text: "Razorpay kitna lagega?", page: null, start_ms: 6000, end_ms: 9000 },
      ],
    },
    rows: [
      {
        id: "R1",
        operation: "unchanged",
        before: baseAgreement.terms[0],
        after: baseAgreement.terms[0],
        source_ids: [],
        review: null,
      },
      {
        id: "R2",
        operation: "modify",
        before: baseAgreement.terms[1],
        after: { id: "R2", kind: "included", text: "Guest booking without login", source_ids: [1], edited: false },
        source_ids: [1],
        review: "pending",
      },
      {
        id: "R3",
        operation: "remove",
        before: baseAgreement.terms[2],
        after: null,
        source_ids: [2],
        review: "pending",
      },
      {
        id: "R4",
        operation: "modify",
        before: baseAgreement.terms[3],
        after: { id: "R4", kind: "included", text: "Online payments enabled", source_ids: [3], edited: false },
        source_ids: [3],
        review: "needs_confirmation",
      },
      {
        id: "R5",
        operation: "add",
        before: null,
        after: { id: "R5", kind: "included", text: "WhatsApp confirmations", source_ids: [2], edited: false },
        source_ids: [2],
        review: "pending",
      },
    ],
    outside_agreement: [
      { operation: "question", target_id: "R4", kind: "outside", text: "Razorpay pricing enquiry", source_ids: [3] },
    ],
  };
}

function draftFromComparison(comp: Comparison): ProposedAgreement {
  const terms = comp.rows
    .map((row) => {
      const useChange = row.review === "pending" || row.review === "accepted";
      const term = useChange ? row.after : row.before;
      if (!term) return null;
      return { ...term, source: useChange ? ("note" as const) : ("baseline" as const) };
    })
    .filter((t): t is NonNullable<typeof t> => t !== null);
  return {
    agreement_id: comp.agreement_id,
    version: comp.base_version + 1,
    revision: comp.revision,
    status: "draft",
    note_id: comp.note.note_id ?? "note-2",
    terms,
  };
}

describe("ScopeDiff Phase 6A (Part 2)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("compares voice note, handles edit/dismiss/409 reload, highlights outside clips, and updates V2 draft", async () => {
    const user = userEvent.setup();
    let currentComp: Comparison | null = null;
    const patchBodies: unknown[] = [];
    let forceConflictOnce = false;

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/contracts/create") {
        return jsonResponse(baseAgreement);
      }
      if (url === "/api/contracts/agr-cafe/confirm") {
        return jsonResponse({ ...baseAgreement, status: "confirmed" });
      }
      if (url === "/api/contracts/agr-cafe/diff" && !init?.method) {
        if (!currentComp) return jsonResponse({ detail: "Compare a voice note first." }, 404);
        return jsonResponse(currentComp);
      }
      if (url === "/api/contracts/agr-cafe/compare") {
        currentComp = makeComparison(1);
        return jsonResponse(currentComp);
      }
      if (url === "/api/contracts/agr-cafe/diff" && init?.method === "PATCH") {
        if (!currentComp) return jsonResponse({ detail: "Compare a voice note first." }, 404);
        const body = JSON.parse(String(init.body));
        patchBodies.push(body);
        if (forceConflictOnce) {
          forceConflictOnce = false;
          currentComp = { ...currentComp, revision: currentComp.revision + 1 };
          return jsonResponse({ detail: "Reload the latest comparison before reviewing." }, 409);
        }
        const change = body.changes[0];
        currentComp = {
          ...currentComp,
          revision: currentComp.revision + 1,
          rows: currentComp.rows.map((r) => {
            if (r.id !== change.id) return r;
            if (change.action === "dismiss") return { ...r, review: "dismissed" };
            if (change.action === "edit") {
              return {
                ...r,
                review: "accepted",
                after: r.after ? { ...r.after, text: change.text, kind: change.kind ?? r.after.kind, edited: true } : null,
              };
            }
            return { ...r, review: "accepted" };
          }),
        };
        return jsonResponse(currentComp);
      }
      if (url === "/api/contracts/agr-cafe/draft") {
        if (!currentComp) return jsonResponse({ detail: "Compare a voice note first." }, 404);
        return jsonResponse(draftFromComparison(currentComp));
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
    await user.click(await screen.findByRole("button", { name: /Compare voice note/i }));

    const wav = new File([new Uint8Array([1, 2, 3])], "later.wav", { type: "audio/wav" });
    await user.upload(screen.getByLabelText("Comparison audio file"), wav);
    await user.click(screen.getByRole("button", { name: /Compare with baseline/i }));

    expect(await screen.findByText(/Changes: V1 → V2 Draft/i)).toBeInTheDocument();
    expect(screen.getByText("Diff Rev 1")).toBeInTheDocument();

    // Exclusion reversal warning shown; remove row R3 has no Edit button
    expect(screen.getByText(/Proposes reversing an exclusion/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit R3" })).not.toBeInTheDocument();

    // Outside agreement item displays & its timed audio chip highlights S3 in the rail
    expect(screen.getByText("Razorpay pricing enquiry")).toBeInTheDocument();
    const s3Buttons = screen.getAllByRole("button", { name: /S3 · 00:06–00:09/i });
    await user.click(s3Buttons[s3Buttons.length - 1]);
    expect(document.querySelector('[data-passage-id="3"]')).toHaveClass("highlighted");

    // Edit R2 wording
    await user.click(screen.getByRole("button", { name: "Edit R2" }));
    const editBox = screen.getByLabelText("Edit wording for R2");
    await user.clear(editBox);
    await user.type(editBox, "Guests book without accounts");
    await user.click(screen.getByRole("button", { name: /Save & accept/i }));
    expect(await screen.findByText("Diff Rev 2")).toBeInTheDocument();

    // Dismiss R5 (addition) -> verify no text/kind sent on dismiss
    await user.click(screen.getByRole("button", { name: "Dismiss R5" }));
    expect(await screen.findByText("Diff Rev 3")).toBeInTheDocument();
    expect(patchBodies[1]).toEqual({ revision: 2, changes: [{ id: "R5", action: "dismiss" }] });

    // Simulate 409 conflict on Accept R4 -> Reload latest recovers cleanly
    forceConflictOnce = true;
    await user.click(screen.getByRole("button", { name: "Accept R4" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Reload the latest comparison/i);
    await user.click(screen.getByRole("button", { name: /Reload latest/i }));
    await waitFor(() => expect(screen.getByText("Diff Rev 4")).toBeInTheDocument());

    // Switch to V2 Draft Preview -> dismissed R5 is gone, edited R2 is present, R4 remains excluded
    await user.click(screen.getByRole("tab", { name: /V2 Draft Preview/i }));
    expect(screen.getByText("Guests book without accounts")).toBeInTheDocument();
    expect(screen.queryByText("WhatsApp confirmations")).not.toBeInTheDocument();
    expect(screen.getByText("Online payments")).toBeInTheDocument();
  });

  it("retries failed comparison using returned note_id and sends replace_revision when replacing", async () => {
    const user = userEvent.setup();
    const comp1 = makeComparison(1);
    const comp2 = makeComparison(2);
    const seenReplaceRevs: Array<string | null> = [];
    let compareAttempts = 0;

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/contracts/create") {
        return jsonResponse({ ...baseAgreement, status: "confirmed" });
      }
      if (url === "/api/contracts/agr-cafe/diff" && !init?.method) {
        return jsonResponse({ detail: "Compare a voice note first." }, 404);
      }
      if (url === "/api/contracts/agr-cafe/compare") {
        compareAttempts += 1;
        const form = init?.body as FormData;
        seenReplaceRevs.push(form.get("replace_revision") as string | null);
        if (compareAttempts === 1) {
          return jsonResponse({ detail: { message: "Qwen timed out.", note_id: "saved-note-99" } }, 504);
        }
        if (compareAttempts === 2) {
          expect(form.get("note_id")).toBe("saved-note-99");
          expect(form.get("file")).toBeNull();
          return jsonResponse(comp1);
        }
        return jsonResponse(comp2);
      }
      if (url === "/api/contracts/agr-cafe/draft") {
        return jsonResponse(draftFromComparison(compareAttempts >= 3 ? comp2 : comp1));
      }
      return jsonResponse({ detail: "Not found" }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<App />);
    await user.click(screen.getByRole("tab", { name: /^Create an agreement/i }));
    await user.click(screen.getByRole("tab", { name: /^Manual input/i }));
    await user.type(screen.getByLabelText("Agreed specifications"), "Table booking.");
    await user.click(screen.getByRole("button", { name: /Create V1 draft/i }));

    await user.click(await screen.findByRole("button", { name: /Compare voice note/i }));
    const wav = new File([new Uint8Array([1, 2])], "note2.wav", { type: "audio/wav" });
    await user.upload(screen.getByLabelText("Comparison audio file"), wav);
    await user.click(screen.getByRole("button", { name: /Compare with baseline/i }));

    // 504 after transcription surfaces Retry comparison button
    expect(await screen.findByRole("alert")).toHaveTextContent(/Qwen timed out/i);
    await user.click(screen.getByRole("button", { name: /Retry comparison/i }));
    expect(await screen.findByText("Diff Rev 1")).toBeInTheDocument();

    // Replace active comparison sends replace_revision=1
    await user.click(screen.getByRole("button", { name: /Compare another note/i }));
    const wav2 = new File([new Uint8Array([3, 4])], "note3.wav", { type: "audio/wav" });
    await user.upload(screen.getByLabelText("Comparison audio file"), wav2);
    await user.click(screen.getByRole("button", { name: /Compare with baseline/i }));
    expect(await screen.findByText("Diff Rev 2")).toBeInTheDocument();
    expect(seenReplaceRevs).toEqual([null, null, "1"]);

    // Resetting agreement clears previous comparison cleanly
    await user.click(screen.getByRole("tab", { name: /^Baseline \(V1\)/i }));
    await user.click(screen.getByRole("button", { name: /New agreement/i }));
    expect(screen.getByRole("heading", { name: "Create an agreement" })).toBeInTheDocument();
  });
});
