import { useEffect, useRef, useState } from "react";
import { Mic, Square, Trash2, Upload } from "lucide-react";

const MAX_RECORDING_SECONDS = 300;
const PREFERRED_MIME_TYPES = [
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/mp4",
  "audio/ogg;codecs=opus",
  "audio/ogg",
];

interface VoiceNoteInputProps {
  file: File | null;
  onFileChange: (file: File | null) => void;
  inputAriaLabel: string;
  idlePrompt: string;
  disabled?: boolean;
}

function pickSupportedMimeType(): string {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") {
    return "";
  }
  return PREFERRED_MIME_TYPES.find((mime) => MediaRecorder.isTypeSupported(mime)) ?? "";
}

function extensionForMime(mime: string): string {
  const lower = mime.toLowerCase();
  if (lower.includes("mp4") || lower.includes("m4a")) return "m4a";
  if (lower.includes("ogg")) return "ogg";
  if (lower.includes("wav")) return "wav";
  return "webm";
}

function formatDuration(totalSeconds: number): string {
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function describeMicError(err: unknown): string {
  if (err instanceof DOMException) {
    if (err.name === "NotAllowedError" || err.name === "PermissionDeniedError") {
      return "Microphone permission was denied. Allow mic access or upload an audio file.";
    }
    if (err.name === "NotFoundError" || err.name === "DevicesNotFoundError") {
      return "No microphone was found on this device. Upload an audio file instead.";
    }
    if (err.name === "NotReadableError" || err.name === "TrackStartError") {
      return "Your microphone is busy in another app. Close it and try again.";
    }
  }
  return "Could not access the microphone. Check permissions or upload an audio file.";
}

export function VoiceNoteInput({
  file,
  onFileChange,
  inputAriaLabel,
  idlePrompt,
  disabled = false,
}: VoiceNoteInputProps) {
  const [recording, setRecording] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [recordError, setRecordError] = useState<string | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const isMountedRef = useRef(true);

  const clearTimer = () => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  };

  const stopStream = () => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
  };

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      clearTimer();
      const recorder = mediaRecorderRef.current;
      if (recorder && recorder.state !== "inactive") {
        recorder.onstop = null;
        recorder.onerror = null;
        recorder.stop();
      }
      mediaRecorderRef.current = null;
      stopStream();
    };
  }, []);

  useEffect(() => {
    if (!file || typeof URL.createObjectURL !== "function") {
      setPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [file]);

  const stopRecording = () => {
    clearTimer();
    const recorder = mediaRecorderRef.current;
    if (recorder && recorder.state !== "inactive") {
      recorder.stop();
    } else {
      stopStream();
      setRecording(false);
    }
  };

  const startRecording = async () => {
    setRecordError(null);
    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === "undefined"
    ) {
      setRecordError("Microphone recording is not supported in this browser. Upload an audio file instead.");
      return;
    }

    onFileChange(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      setRecordError(describeMicError(err));
      return;
    }

    if (!isMountedRef.current) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }

    streamRef.current = stream;
    chunksRef.current = [];

    const preferredMime = pickSupportedMimeType();
    let recorder: MediaRecorder;
    try {
      recorder = preferredMime
        ? new MediaRecorder(stream, { mimeType: preferredMime })
        : new MediaRecorder(stream);
    } catch {
      stopStream();
      setRecordError("Could not start audio recorder in this browser.");
      return;
    }

    mediaRecorderRef.current = recorder;

    recorder.ondataavailable = (event: BlobEvent) => {
      if (event.data && event.data.size > 0) {
        chunksRef.current.push(event.data);
      }
    };

    recorder.onerror = () => {
      clearTimer();
      stopStream();
      mediaRecorderRef.current = null;
      if (!isMountedRef.current) return;
      setRecording(false);
      setRecordError("Recording failed. Please check your microphone and try again.");
    };

    recorder.onstop = () => {
      clearTimer();
      stopStream();
      mediaRecorderRef.current = null;
      if (!isMountedRef.current) return;
      setRecording(false);

      const actualMime = recorder.mimeType || preferredMime || "audio/webm";
      const blob = new Blob(chunksRef.current, { type: actualMime });
      chunksRef.current = [];
      if (blob.size === 0) {
        setRecordError("Recorded audio was empty. Try speaking closer to the mic.");
        return;
      }
      const ext = extensionForMime(actualMime);
      const recordedFile = new File([blob], `voice-note.${ext}`, { type: actualMime });
      onFileChange(recordedFile);
    };

    recorder.start();
    setRecording(true);
    setElapsedSeconds(0);
    timerRef.current = window.setInterval(() => {
      setElapsedSeconds((prev) => {
        const next = prev + 1;
        if (next >= MAX_RECORDING_SECONDS) {
          stopRecording();
        }
        return next;
      });
    }, 1000);
  };

  const handleClear = () => {
    setRecordError(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
    onFileChange(null);
  };

  return (
    <div className="stack-sm">
      {recordError && (
        <div className="alert alert-error" role="alert">
          <span>{recordError}</span>
        </div>
      )}

      <div className="voice-input-row">
        <label className={`dropzone voice-dropzone${disabled || recording ? " is-disabled" : ""}`}>
          <div className="row-wrap">
            <Upload size={16} aria-hidden="true" />
            <span className="field-label">
              {file ? file.name : idlePrompt}
            </span>
          </div>
          <input
            ref={fileInputRef}
            aria-label={inputAriaLabel}
            type="file"
            accept="audio/*,.wav,.mp3,.m4a,.ogg,.webm,.aac,.flac"
            disabled={disabled || recording}
            onChange={(e) => {
              setRecordError(null);
              onFileChange(e.target.files?.[0] ?? null);
            }}
          />
        </label>

        <div className="voice-record-panel">
          {recording ? (
            <button
              type="button"
              className="btn btn-recording"
              onClick={stopRecording}
            >
              <Square size={14} aria-hidden="true" />
              <span>Stop ({formatDuration(elapsedSeconds)})</span>
            </button>
          ) : (
            <button
              type="button"
              className="btn"
              disabled={disabled}
              onClick={startRecording}
            >
              <Mic size={15} aria-hidden="true" />
              <span>Record voice note</span>
            </button>
          )}
          <span className="voice-record-hint">
            {recording ? (
              <span className="record-live-badge">
                <span className="recording-dot" aria-hidden="true" />
                Recording · max 05:00
              </span>
            ) : (
              "Or record directly from mic"
            )}
          </span>
        </div>
      </div>

      {file && !recording && (
        <div className="audio-preview-bar">
          <div className="row-wrap" style={{ justifyContent: "space-between" }}>
            <div className="row-wrap">
              <span className="code-chip">{file.name}</span>
              <span style={{ fontSize: "12px", color: "var(--ink-secondary)" }}>
                {formatFileSize(file.size)}
              </span>
            </div>
            <button
              type="button"
              className="btn btn-sm btn-danger-ghost"
              disabled={disabled}
              onClick={handleClear}
              aria-label="Clear audio"
            >
              <Trash2 size={14} aria-hidden="true" />
              Clear
            </button>
          </div>
          {previewUrl && (
            <audio
              className="audio-player"
              controls
              preload="metadata"
              src={previewUrl}
            />
          )}
        </div>
      )}
    </div>
  );
}
