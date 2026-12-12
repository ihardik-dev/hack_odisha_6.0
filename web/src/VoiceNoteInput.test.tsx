import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { VoiceNoteInput } from "./components/VoiceNoteInput";

class MockMediaRecorder {
  static nextMimeType = "audio/webm";
  static nextChunks: BlobPart[] = [new Uint8Array([1, 2, 3, 4])];
  static isTypeSupported = vi.fn((mime: string) => mime === "audio/webm");
  static instances: MockMediaRecorder[] = [];

  state: RecordingState = "inactive";
  mimeType: string;
  ondataavailable: ((event: BlobEvent) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: ((event: Event) => void) | null = null;

  constructor(_stream: MediaStream, options?: MediaRecorderOptions) {
    this.mimeType = options?.mimeType || MockMediaRecorder.nextMimeType;
    MockMediaRecorder.instances.push(this);
  }

  start() {
    this.state = "recording";
  }

  stop() {
    this.state = "inactive";
    for (const part of MockMediaRecorder.nextChunks) {
      const blob = part instanceof Blob ? part : new Blob([part], { type: this.mimeType });
      this.ondataavailable?.({ data: blob } as BlobEvent);
    }
    this.onstop?.();
  }
}

describe("VoiceNoteInput recording", () => {
  const originalMediaDevices = navigator.mediaDevices;
  const originalMediaRecorder = globalThis.MediaRecorder;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    MockMediaRecorder.instances = [];
    MockMediaRecorder.nextMimeType = "audio/webm";
    MockMediaRecorder.nextChunks = [new Uint8Array([1, 2, 3, 4])];
    MockMediaRecorder.isTypeSupported = vi.fn((mime: string) => mime === "audio/webm");
  });

  afterEach(() => {
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: originalMediaDevices,
    });
    globalThis.MediaRecorder = originalMediaRecorder;
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("shows an error when MediaRecorder is unavailable", async () => {
    const user = userEvent.setup();
    const onFileChange = vi.fn();
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: undefined });
    // @ts-expect-error testing missing browser API
    globalThis.MediaRecorder = undefined;

    render(
      <VoiceNoteInput
        file={null}
        onFileChange={onFileChange}
        inputAriaLabel="Audio file"
        idlePrompt="Select audio"
      />,
    );

    await user.click(screen.getByRole("button", { name: /record voice note/i }));
    expect(screen.getByRole("alert")).toHaveTextContent(/not supported/i);
    expect(onFileChange).not.toHaveBeenCalled();
  });

  it("handles microphone permission denial cleanly", async () => {
    const user = userEvent.setup();
    const onFileChange = vi.fn();
    globalThis.MediaRecorder = MockMediaRecorder as unknown as typeof MediaRecorder;
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: vi.fn().mockRejectedValue(new DOMException("Denied", "NotAllowedError")),
      },
    });

    render(
      <VoiceNoteInput
        file={null}
        onFileChange={onFileChange}
        inputAriaLabel="Audio file"
        idlePrompt="Select audio"
      />,
    );

    await user.click(screen.getByRole("button", { name: /record voice note/i }));
    expect(screen.getByRole("alert")).toHaveTextContent(/permission was denied/i);
    expect(screen.getByRole("button", { name: /record voice note/i })).toBeInTheDocument();
  });

  it("rejects empty recordings and still stops microphone tracks", async () => {
    const user = userEvent.setup();
    const onFileChange = vi.fn();
    const stopTrack = vi.fn();
    MockMediaRecorder.nextChunks = [];
    globalThis.MediaRecorder = MockMediaRecorder as unknown as typeof MediaRecorder;
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: vi.fn().mockResolvedValue({
          getTracks: () => [{ stop: stopTrack }],
        }),
      },
    });

    render(
      <VoiceNoteInput
        file={null}
        onFileChange={onFileChange}
        inputAriaLabel="Audio file"
        idlePrompt="Select audio"
      />,
    );

    await user.click(screen.getByRole("button", { name: /record voice note/i }));
    await user.click(screen.getByRole("button", { name: /stop/i }));

    expect(stopTrack).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("alert")).toHaveTextContent(/empty/i);
    expect(onFileChange).toHaveBeenCalledTimes(1);
    expect(onFileChange).toHaveBeenCalledWith(null);
  });

  it("stops active recording and releases mic tracks on unmount", async () => {
    const user = userEvent.setup();
    const stopTrack = vi.fn();
    globalThis.MediaRecorder = MockMediaRecorder as unknown as typeof MediaRecorder;
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: vi.fn().mockResolvedValue({
          getTracks: () => [{ stop: stopTrack }],
        }),
      },
    });

    const { unmount } = render(
      <VoiceNoteInput
        file={null}
        onFileChange={vi.fn()}
        inputAriaLabel="Audio file"
        idlePrompt="Select audio"
      />,
    );

    await user.click(screen.getByRole("button", { name: /record voice note/i }));
    expect(MockMediaRecorder.instances[0].state).toBe("recording");

    act(() => {
      unmount();
    });

    expect(MockMediaRecorder.instances[0].state).toBe("inactive");
    expect(stopTrack).toHaveBeenCalledTimes(1);
  });

  it("records a voice note and submits it to /api/notes/analyze in ConversationWorkspace", async () => {
    const user = userEvent.setup();
    const stopTrack = vi.fn();
    globalThis.MediaRecorder = MockMediaRecorder as unknown as typeof MediaRecorder;
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: vi.fn().mockResolvedValue({
          getTracks: () => [{ stop: stopTrack }],
        }),
      },
    });

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          note_id: "note-rec-1",
          transcript: "Launch by Friday.",
          english_translation: "Launch by Friday.",
          duration_ms: 2100,
          format: "transliterate",
          playback: "Full note",
          segments: [],
          summary: "Launch target is Friday.",
          decisions: ["Launch by Friday"],
          action_items: [],
          questions: [],
          unresolved_points: [],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    globalThis.fetch = fetchMock as typeof fetch;

    render(<App />);
    await user.click(screen.getByRole("tab", { name: /^Summarise a conversation/i }));

    await user.click(screen.getByRole("button", { name: /record voice note/i }));
    expect(screen.getByLabelText("Audio file")).toBeDisabled();

    await user.click(screen.getByRole("button", { name: /stop/i }));
    expect(stopTrack).toHaveBeenCalledTimes(1);
    expect(screen.getAllByText("voice-note.webm").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByRole("button", { name: /clear audio/i })).toBeInTheDocument();

    const submitBtn = screen.getByRole("button", { name: /analyse voice note/i });
    expect(submitBtn).toBeEnabled();
    await user.click(submitBtn);

    expect(await screen.findByText("Launch target is Friday.")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/analyze?style=transliterate&timed=false",
      expect.objectContaining({ method: "POST" }),
    );
    const body = fetchMock.mock.calls[0][1]?.body as FormData;
    const uploaded = body.get("file") as File;
    expect(uploaded).toBeInstanceOf(File);
    expect(uploaded.name).toBe("voice-note.webm");
  });
});
