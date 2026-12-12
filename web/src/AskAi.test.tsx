import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import type { Agreement, Analysis, AskResponse } from "./api";

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const casualAnalysis: Analysis = {
  note_id: "note-casual",
  transcript: "Kal Goa chalein? Budget 5000 rakhte hain.",
  duration_ms: 4000,
  format: "transliterate",
  playback: "Full note",
  segments: [],
  english_translation: "Should we go to Goa tomorrow? Let's keep the budget at 5000.",
  summary: "Casual Goa trip discussion.",
  decisions: [],
  action_items: [],
  questions: ["Go to Goa tomorrow?"],
  unresolved_points: [],
};

const pdfAgreement: Agreement = {
  id: "agr-pdf",
  version: 1,
  revision: 1,
  status: "draft",
  source: {
    kind: "pdf",
    note_id: null,
    transcript: null,
    passages: [
      { id: 1, text: "Table booking requires login.", page: 1, start_ms: null, end_ms: null },
      { id: 2, text: "Online payments are excluded.", page: 2, start_ms: null, end_ms: null },
    ],
  },
  terms: [
    { id: "R1", kind: "included", text: "Table booking requires login", source_ids: [1], edited: false },
    { id: "R4", kind: "excluded", text: "Online payments", source_ids: [2], edited: false },
  ],
  outside_agreement: [],
};

describe("ScopeDiff Phase 6A (Part 4 - Ask AI)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    window.history.pushState({}, "", "/");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("answers conversation-only questions, plays untimed audio citation, and shows approval limits", async () => {
    const user = userEvent.setup();
    const playSpy = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();

    const convAnswer: AskResponse = {
      mode: "conversation",
      question: "What was decided vs left open?",
      answer: "They suggested going to Goa tomorrow with a 5000 budget, phrased as an open question.",
      spoken_summary: "Asked about going to Goa tomorrow.",
      approval_status: "No agreement is attached; formal approval cannot be confirmed from the conversation alone.",
      missing_evidence: "No confirmation on travel dates or hotel booking.",
      citations: [
        {
          kind: "spoken",
          note_id: "note-casual",
          passage_id: 1,
          quote: "Kal Goa chalein? Budget 5000 rakhte hain.",
          audio_url: "/api/notes/note-casual/audio",
          playback: "Full note",
          start_ms: null,
          end_ms: null,
        },
        {
          kind: "approval",
          version: null,
          decision: "no_agreement",
          recorded_at: null,
          summary: "No agreement or approval history is attached to this conversation.",
        },
      ],
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("/api/analyze")) {
        return jsonResponse(casualAnalysis);
      }
      if (url === "/api/notes/note-casual/ask" && init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        expect(body.question).toBe("What was decided vs left open?");
        return jsonResponse(convAnswer);
      }
      return jsonResponse({ detail: "Not found" }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<App />);
    await user.click(screen.getByRole("tab", { name: /^Summarise a conversation/i }));
    const wav = new File([new Uint8Array([1, 2])], "casual.wav", { type: "audio/wav" });
    await user.upload(screen.getByLabelText("Audio file"), wav);
    await user.click(screen.getByRole("button", { name: /Analyse voice note/i }));

    expect(await screen.findByText("Casual Goa trip discussion.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Ask AI$/i })).toBeDisabled();

    // Click suggested question chip
    await user.click(screen.getByRole("button", { name: /What was decided vs left open\?/i }));
    expect(await screen.findByText(/phrased as an open question/i)).toBeInTheDocument();
    expect(screen.getByText(/No confirmation on travel dates/i)).toBeInTheDocument();
    expect(screen.getByText(/formal approval cannot be confirmed/i)).toBeInTheDocument();

    // Click Play recording on untimed SpokenCitation
    await user.click(screen.getByRole("button", { name: /Play recording/i }));
    expect(playSpy).toHaveBeenCalled();
  });

  it("answers agreement questions with timed clip playback, PDF/version/approval citations, and recovers from 502", async () => {
    const user = userEvent.setup();
    const playSpy = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
    const pauseSpy = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    let failOnce = true;

    const agrAnswer: AskResponse = {
      mode: "agreement",
      question: "Did the client ever approve Razorpay integration?",
      answer: "The client asked for a price and deferred implementation. No recorded approval includes Razorpay.",
      spoken_summary: "Client asked Razorpay pricing and instructed not to add payments now.",
      approval_status: "No formal client approval includes Razorpay; V1 baseline explicitly excludes online payments.",
      missing_evidence: null,
      citations: [
        {
          kind: "spoken",
          note_id: "note-2",
          passage_id: 3,
          quote: "Razorpay ka kitna lagega? Abhi payment add mat karna.",
          audio_url: "/api/notes/note-2/audio",
          playback: "Timed segments",
          start_ms: 6000,
          end_ms: 9000,
        },
        {
          kind: "source",
          source_kind: "pdf",
          passage_id: 2,
          quote: "Online payments are excluded.",
          page: 2,
        },
        {
          kind: "version",
          version: 1,
          status: "confirmed",
          term_id: "R4",
          term_kind: "excluded",
          text: "Online payments",
        },
        {
          kind: "approval",
          version: null,
          decision: "no_client_approval",
          recorded_at: null,
          summary: "No formal client approval has been recorded for any version.",
        },
      ],
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/contracts/create") {
        return jsonResponse(pdfAgreement);
      }
      if (url === "/api/contracts/agr-pdf/ask" && init?.method === "POST") {
        if (failOnce) {
          failOnce = false;
          return jsonResponse({ detail: "The answer cited an unknown passage. Please retry." }, 502);
        }
        return jsonResponse(agrAnswer);
      }
      return jsonResponse({ detail: "Not found" }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<App />);
    await user.click(screen.getByRole("tab", { name: /^Create an agreement/i }));
    await user.click(screen.getByRole("tab", { name: /^Manual input/i }));
    await user.type(screen.getByLabelText("Agreed specifications"), "Table booking requires login.");
    await user.click(screen.getByRole("button", { name: /Create V1 draft/i }));

    await user.click(await screen.findByRole("tab", { name: /^Ask AI$/i }));
    const input = screen.getByLabelText("Ask AI question");
    await user.type(input, "Did the client ever approve Razorpay integration?");
    await user.click(screen.getByRole("button", { name: /^Ask AI$/i }));

    // Surfaces 502 error without losing question text, then retry succeeds
    expect(await screen.findByRole("alert")).toHaveTextContent(/cited an unknown passage/i);
    await user.click(screen.getByRole("button", { name: /^Ask AI$/i }));

    expect(await screen.findByText(/No recorded approval includes Razorpay/i)).toBeInTheDocument();
    expect(screen.getByText("Cited Evidence (4)")).toBeInTheDocument();
    expect(screen.getByText("00:06–00:09")).toBeInTheDocument();
    expect(screen.getByText("p.2")).toBeInTheDocument();
    expect(screen.getByText("V1 Confirmed")).toBeInTheDocument();

    // Playing timed clip seeks to 6s and pauses once audio passes 9s
    await user.click(screen.getByRole("button", { name: /Play clip/i }));
    const audioEl = document.querySelector("audio")!;
    expect(audioEl.getAttribute("src")).toBe("/api/notes/note-2/audio");
    expect(audioEl.currentTime).toBe(6);
    expect(playSpy).toHaveBeenCalled();

    audioEl.currentTime = 9.2;
    fireEvent.timeUpdate(audioEl);
    expect(pauseSpy).toHaveBeenCalled();
  });
});
