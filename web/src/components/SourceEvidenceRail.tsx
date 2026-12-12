import { useEffect, useRef, useState } from "react";
import { FileText, Mic, Play, Volume2 } from "lucide-react";
import { noteAudioUrl, type Passage, type PlaybackKind } from "../api";

export function formatMs(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

interface SourceEvidenceRailProps {
  title: string;
  sourceKind: "voice" | "pdf" | "manual";
  noteId: string | null;
  playbackLabel?: PlaybackKind;
  durationMs?: number | null;
  passages: Passage[];
  highlightedIds?: number[];
  rawTranscript?: string | null;
  embedded?: boolean;
}

export function SourceEvidenceRail({
  title,
  sourceKind,
  noteId,
  playbackLabel,
  durationMs,
  passages,
  highlightedIds = [],
  rawTranscript,
  embedded = false,
}: SourceEvidenceRailProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const clipEndSecRef = useRef<number | null>(null);
  const [activePassageId, setActivePassageId] = useState<number | null>(null);
  const [showRaw, setShowRaw] = useState(false);

  useEffect(() => {
    setActivePassageId(null);
    clipEndSecRef.current = null;
  }, [noteId, passages]);

  function playClip(passage: Passage) {
    const audio = audioRef.current;
    if (!audio || passage.start_ms === null) return;
    clipEndSecRef.current = passage.end_ms !== null ? passage.end_ms / 1000 : null;
    audio.currentTime = passage.start_ms / 1000;
    setActivePassageId(passage.id);
    const maybePromise = audio.play();
    if (maybePromise && typeof maybePromise.catch === "function") {
      maybePromise.catch(() => {});
    }
  }

  function handleTimeUpdate() {
    const audio = audioRef.current;
    const stopAt = clipEndSecRef.current;
    if (audio && stopAt !== null && audio.currentTime >= stopAt) {
      audio.pause();
      clipEndSecRef.current = null;
      setActivePassageId(null);
    }
  }

  const effectivePlayback: PlaybackKind =
    playbackLabel ?? (passages.some((p) => p.start_ms !== null) ? "Timed segments" : "Full note");

  const Wrapper = embedded ? "div" : "aside";

  return (
    <Wrapper className={embedded ? "stack-md" : "rail-sticky"} aria-label={title}>
      {sourceKind === "voice" && noteId && (
        <div className="card">
          <div className="card-header">
            <div className="row-wrap">
              <Volume2 size={16} aria-hidden="true" />
              <strong style={{ fontSize: "14px" }}>Recording Playback</strong>
            </div>
            <span className="pill">{effectivePlayback}</span>
          </div>
          <div className="card-body stack-sm">
            <audio
              ref={audioRef}
              aria-label="Recording playback"
              controls
              preload="metadata"
              src={noteAudioUrl(noteId)}
              onTimeUpdate={handleTimeUpdate}
              style={{ width: "100%" }}
            />
            <div className="row-wrap" style={{ justifyContent: "space-between", fontSize: "12px", color: "var(--ink-muted)" }}>
              <span className="mono">note:{noteId.slice(0, 10)}</span>
              {typeof durationMs === "number" && (
                <span className="mono">Duration {formatMs(durationMs)}</span>
              )}
            </div>
          </div>
        </div>
      )}

      <div className="card">
        <div className="card-header">
          <div className="row-wrap">
            {sourceKind === "voice" ? (
              <Mic size={16} aria-hidden="true" />
            ) : (
              <FileText size={16} aria-hidden="true" />
            )}
            <strong style={{ fontSize: "14px" }}>{title}</strong>
          </div>
          {rawTranscript && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setShowRaw((prev) => !prev)}
            >
              {showRaw ? "Passages" : "Full transcript"}
            </button>
          )}
        </div>
        <div className="card-body">
          {showRaw && rawTranscript ? (
            <p style={{ margin: 0, fontSize: "13.5px", whiteSpace: "pre-wrap" }}>{rawTranscript}</p>
          ) : (
            <div className="passage-list">
              {passages.map((passage) => {
                const isHighlighted =
                  highlightedIds.includes(passage.id) || activePassageId === passage.id;
                const hasTime = passage.start_ms !== null && passage.end_ms !== null;
                return (
                  <div
                    key={passage.id}
                    className={`passage-item${isHighlighted ? " highlighted" : ""}`}
                    data-passage-id={passage.id}
                  >
                    <div className="passage-meta">
                      <div className="row-wrap" style={{ gap: "6px" }}>
                        <span className="code-chip">S{passage.id}</span>
                        {passage.page !== null && (
                          <span className="code-chip">p.{passage.page}</span>
                        )}
                        {hasTime && (
                          <span className="code-chip">
                            {formatMs(passage.start_ms!)}–{formatMs(passage.end_ms!)}
                          </span>
                        )}
                      </div>
                      {sourceKind === "voice" && noteId && hasTime && (
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => playClip(passage)}
                        >
                          <Play size={12} aria-hidden="true" />
                          Play clip
                        </button>
                      )}
                    </div>
                    <p className="passage-text">{passage.text}</p>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </Wrapper>
  );
}
