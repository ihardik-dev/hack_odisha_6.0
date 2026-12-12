import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import type { Agreement, Analysis, Source } from "./api";

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const sampleAnalysis: Analysis = {
  note_id: "note-abc-123",
  transcript: "Kal Goa chalein? Razorpay mat lagana.",
  duration_ms: 6000,
  format: "transliterate",
  playback: "Timed segments",
  segments: [
    { start_ms: 0, end_ms: 2000, text: "Kal Goa chalein?" },
    { start_ms: 2000, end_ms: 5000, text: "Razorpay mat lagana." },
  ],
  english_translation: "Should we go to Goa tomorrow? Don't add Razorpay.",
  summary: "Discussed a Goa trip and decided against adding Razorpay.",
  decisions: ["Do not add Razorpay"],
  action_items: ["Confirm travel dates"],
  questions: ["Go to Goa tomorrow?"],
  unresolved_points: ["Final budget"],
};

const sampleAgreement: Agreement = {
  id: "agr-1",
  version: 1,
  revision: 1,
  status: "draft",
  source: {
    kind: "pdf",
    note_id: null,
    transcript: null,
    passages: [
      { id: 1, text: "Table booking requires login.", page: 1, start_ms: null, end_ms: null },
      { id: 2, text: "WhatsApp pricing enquiry?", page: 2, start_ms: null, end_ms: null },
    ],
  },
  terms: [
    { id: "R1", kind: "included", text: "Table booking requires login", source_ids: [1], edited: false },
  ],
  outside_agreement: [
    { id: "R2", kind: "outside", text: "WhatsApp pricing enquiry", source_ids: [2], edited: false },
  ],
};

describe("ScopeDiff Phase 6A (Part 1)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("analyzes a timed note, seeks audio on clip click, and hands off note_id to agreement", async () => {
    const user = userEvent.setup();
    const playSpy = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("/api/analyze")) {
        return jsonResponse(sampleAnalysis);
      }
      if (url === "/api/contracts/create") {
        const body = init?.body as FormData;
        expect(body.get("note_id")).toBe("note-abc-123");
        expect(body.get("file")).toBeNull();
        return jsonResponse({
          ...sampleAgreement,
          id: "note-abc-123",
          source: {
            kind: "voice",
            note_id: "note-abc-123",
            transcript: sampleAnalysis,
            passages: [
              { id: 1, text: "Kal Goa chalein?", page: null, start_ms: 0, end_ms: 2000 },
              { id: 2, text: "Razorpay mat lagana.", page: null, start_ms: 2000, end_ms: 5000 },
            ],
          },
        });
      }
      return jsonResponse({ detail: "Not found" }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<App />);
    expect(screen.queryByText("Workspace ready")).not.toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /^Create an agreement/i })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: /^Summarise a conversation/i })).toHaveAttribute("aria-selected", "false");
    const workflowTabs = screen.getAllByRole("tab");
    expect(workflowTabs[0]).toHaveTextContent(/Create an agreement/i);
    expect(workflowTabs[1]).toHaveTextContent(/Summarise a conversation/i);
    await user.click(screen.getByRole("tab", { name: /^Summarise a conversation/i }));
    const audioInput = screen.getByLabelText("Audio file");
    const wav = new File([new Uint8Array([1, 2, 3])], "note.wav", { type: "audio/wav" });
    await user.upload(audioInput, wav);
    await user.click(screen.getByRole("button", { name: /Analyse voice note/i }));

    expect(await screen.findByText(/Discussed a Goa trip/i)).toBeInTheDocument();
    expect(screen.getByText("Timed segments")).toBeInTheDocument();
    expect(screen.getByText("00:02–00:05")).toBeInTheDocument();

    const clipButtons = screen.getAllByRole("button", { name: /Play clip/i });
    await user.click(clipButtons[1]);
    const audioEl = document.querySelector("audio")!;
    expect(audioEl.currentTime).toBe(2);
    expect(playSpy).toHaveBeenCalled();

    // Handoff reuses note_id without re-uploading audio
    await user.click(screen.getByRole("button", { name: /Create agreement/i }));
    expect(await screen.findByText("Agreement V1")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/contracts/create",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("shows Full note label when untimed and handles provider/network errors cleanly", async () => {
    const user = userEvent.setup();
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(
        jsonResponse({
          ...sampleAnalysis,
          playback: "Full note",
          segments: [],
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    render(<App />);
    await user.click(screen.getByRole("tab", { name: /^Summarise a conversation/i }));
    const wav = new File([new Uint8Array([1])], "casual.wav", { type: "audio/wav" });
    await user.upload(screen.getByLabelText("Audio file"), wav);
    await user.click(screen.getByRole("button", { name: /Analyse voice note/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/Could not reach the ScopeDiff server/i);

    await user.click(screen.getByRole("button", { name: /Analyse voice note/i }));
    expect(await screen.findByText("Full note")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Play clip/i })).not.toBeInTheDocument();
  });

  it("previews PDF pages, falls back to manual entry on unreadable PDF, and confirms V1 after edits", async () => {
    const user = userEvent.setup();
    let currentAgr = structuredClone(sampleAgreement);

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/contracts/extract") {
        const body = init?.body as FormData;
        const file = body.get("file") as File;
        if (file.name === "broken.pdf") {
          return jsonResponse({ detail: "Cannot read page 2. Paste the terms manually." }, 422);
        }
        const preview: Source = sampleAgreement.source;
        return jsonResponse(preview);
      }
      if (url === "/api/contracts/create") {
        return jsonResponse(currentAgr);
      }
      if (url === "/api/contracts/agr-1" && init?.method === "PATCH") {
        const patch = JSON.parse(String(init.body));
        if (patch.revision !== currentAgr.revision) {
          return jsonResponse({ detail: "The draft changed or was confirmed. Reload the agreement." }, 409);
        }
        if (patch.remove?.includes("R1")) {
          currentAgr = {
            ...currentAgr,
            revision: currentAgr.revision + 1,
            terms: [],
          };
          return jsonResponse(currentAgr);
        }
        currentAgr = {
          ...currentAgr,
          revision: currentAgr.revision + 1,
          terms: [
            ...currentAgr.terms,
            { id: "R2", kind: "included", text: "WhatsApp pricing enquiry", source_ids: [2], edited: true },
          ],
          outside_agreement: [],
        };
        return jsonResponse(currentAgr);
      }
      if (url === "/api/contracts/agr-1" && !init?.method) {
        return jsonResponse(currentAgr);
      }
      if (url === "/api/contracts/agr-1/confirm") {
        currentAgr = { ...currentAgr, status: "confirmed" };
        return jsonResponse(currentAgr);
      }
      return jsonResponse({ detail: "Unknown" }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<App />);
    await user.click(screen.getByRole("tab", { name: /^Create an agreement/i }));
    await user.click(screen.getByRole("tab", { name: /^Contract PDF/i }));

    // Unreadable PDF offers manual fallback
    const badPdf = new File([new Uint8Array([37, 80, 68, 70])], "broken.pdf", { type: "application/pdf" });
    await user.upload(screen.getByLabelText("Contract PDF file"), badPdf);
    await user.click(screen.getByRole("button", { name: /Preview extracted pages/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Cannot read page 2/i);

    await user.click(screen.getByRole("button", { name: /Enter manually/i }));
    expect(screen.getByLabelText("Agreed specifications")).toBeInTheDocument();

    await user.type(screen.getByLabelText("Agreed specifications"), "Table booking requires login.");
    await user.click(screen.getByRole("button", { name: /Create V1 draft/i }));

    expect((await screen.findAllByText("V1 Draft · Rev 1")).length).toBeGreaterThan(0);
    const header = document.querySelector("header.topbar")!;
    expect(header).not.toHaveTextContent(/V1 Draft|V1 Confirmed|Approved|Rev \d+/i);

    // Clicking source badge highlights passage in right rail
    await user.click(screen.getByRole("button", { name: "S2 · p.2" }));
    const passage2 = document.querySelector('[data-passage-id="2"]');
    expect(passage2).toHaveClass("highlighted");

    // Promote outside item into V1
    await user.click(screen.getByRole("button", { name: /Include in V1/i }));
    expect((await screen.findAllByText("V1 Draft · Rev 2")).length).toBeGreaterThan(0);

    // Simulate external revision bump to test 409 conflict & reload
    currentAgr = { ...currentAgr, revision: 3 };
    await user.click(screen.getByRole("button", { name: "Remove R1" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/draft changed/i);
    await user.click(screen.getByRole("button", { name: /Reload latest/i }));
    await waitFor(() => expect(screen.getAllByText("V1 Draft · Rev 3").length).toBeGreaterThan(0));

    // Confirm V1 baseline
    await user.click(screen.getByRole("button", { name: /Confirm V1 baseline/i }));
    expect(await screen.findByText("V1 Confirmed Baseline")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Add clause/i })).not.toBeInTheDocument();
  });

  it("supports inline edit, add clause, and disables Confirm when active terms are empty", async () => {
    const user = userEvent.setup();
    let currentAgr = structuredClone(sampleAgreement);

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/contracts/create") {
        return jsonResponse(currentAgr);
      }
      if (url === "/api/contracts/agr-1" && init?.method === "PATCH") {
        const patch = JSON.parse(String(init.body));
        if (patch.remove?.includes("R1")) {
          currentAgr = { ...currentAgr, revision: currentAgr.revision + 1, terms: [] };
        } else if (patch.upsert?.[0]?.id === "R1") {
          currentAgr = {
            ...currentAgr,
            revision: currentAgr.revision + 1,
            terms: [{ ...currentAgr.terms[0], text: patch.upsert[0].text, edited: true }],
          };
        } else {
          currentAgr = {
            ...currentAgr,
            revision: currentAgr.revision + 1,
            terms: [
              ...currentAgr.terms,
              { id: "R3", kind: patch.upsert[0].kind, text: patch.upsert[0].text, source_ids: patch.upsert[0].source_ids, edited: true },
            ],
          };
        }
        return jsonResponse(currentAgr);
      }
      return jsonResponse({ detail: "Unknown" }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<App />);
    await user.click(screen.getByRole("tab", { name: /^Create an agreement/i }));
    await user.click(screen.getByRole("tab", { name: /^Manual input/i }));
    await user.type(screen.getByLabelText("Agreed specifications"), "Table booking requires login.");
    await user.click(screen.getByRole("button", { name: /Create V1 draft/i }));

    expect((await screen.findAllByText("V1 Draft · Rev 1")).length).toBeGreaterThan(0);
    const header = document.querySelector("header.topbar")!;
    expect(header).not.toHaveTextContent(/V1 Draft|V1 Confirmed|Approved|Rev \d+/i);

    // Inline edit R1
    await user.click(screen.getByRole("button", { name: "Edit R1" }));
    const editInput = screen.getByLabelText("Clause wording");
    await user.clear(editInput);
    await user.type(editInput, "Table booking requires verified login");
    await user.click(screen.getByRole("button", { name: /Save change/i }));
    expect(await screen.findByText("Table booking requires verified login")).toBeInTheDocument();

    // Remove R1 -> Confirm V1 baseline becomes disabled when 0 terms remain
    await user.click(screen.getByRole("button", { name: "Remove R1" }));
    const confirmBtn = await screen.findByRole("button", { name: /Confirm V1 baseline/i });
    expect(confirmBtn).toBeDisabled();

    // Add a new clause -> Confirm button enables again
    await user.click(screen.getByRole("button", { name: /Add clause/i }));
    await user.type(screen.getByLabelText("New clause text"), "Email confirmations included");
    await user.click(screen.getByRole("button", { name: /Add to draft/i }));
    expect(await screen.findByText("Email confirmations included")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Confirm V1 baseline/i })).toBeEnabled();
  });
});
