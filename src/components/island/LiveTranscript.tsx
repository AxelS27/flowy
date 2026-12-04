import { useEffect, useLayoutEffect, useRef, useState } from "react";

const LINE_HEIGHT_PX = 17;
const SCROLL_IDLE_MS = 800;

interface LiveTranscriptProps {
  finalText: string;
  interimText: string;
  /** follow: always shows the newest words, no user scrolling. scroll: user-scrollable, opens at the end. */
  mode: "follow" | "scroll";
  lines: 2 | 4;
}

/** Read-only live transcript: settled words in white, the partial words faded. */
export function LiveTranscript({ finalText, interimText, mode, lines }: LiveTranscriptProps) {
  const boxRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const scrollIdleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [overflowing, setOverflowing] = useState(false);
  const [scrolling, setScrolling] = useState(false);

  const finalPart = finalText.trim();
  const interimPart = interimText.trim();

  // Both modes stay top-aligned so 1-line text never jumps between listening and paused.
  // In follow mode, pin scrollTop to the bottom whenever text grows so the newest words stay visible.
  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    if (mode === "follow") {
      const update = () => {
        box.scrollTop = box.scrollHeight;
        setOverflowing(box.scrollHeight > box.clientHeight + 1);
      };
      update();
      const text = textRef.current;
      if (!text) return;
      const observer = new ResizeObserver(update);
      observer.observe(text);
      observer.observe(box);
      return () => observer.disconnect();
    }
    setOverflowing(false);
    box.scrollTop = box.scrollHeight;
  }, [mode, lines, finalPart, interimPart]);

  useEffect(() => () => {
    if (scrollIdleTimerRef.current) clearTimeout(scrollIdleTimerRef.current);
  }, []);

  const handleScroll = () => {
    if (mode !== "scroll") return;
    setScrolling(true);
    if (scrollIdleTimerRef.current) clearTimeout(scrollIdleTimerRef.current);
    scrollIdleTimerRef.current = setTimeout(() => setScrolling(false), SCROLL_IDLE_MS);
  };

  const body = (
    <>
      {finalPart && <span className="island-transcript-final">{finalPart}</span>}
      {finalPart && interimPart ? " " : null}
      {interimPart && <span className="island-transcript-interim">{interimPart}</span>}
    </>
  );

  const height = lines * LINE_HEIGHT_PX;

  return (
    <div
      ref={boxRef}
      className={`island-transcript${mode === "scroll" ? ` island-scroll${scrolling ? " is-scrolling" : ""}` : ""}`}
      data-mode={mode}
      style={{ height }}
      onScroll={handleScroll}
    >
      <div ref={textRef}>{body}</div>
      {mode === "follow" && overflowing && (
        <span className="island-transcript-ellipsis" aria-hidden="true">…</span>
      )}
    </div>
  );
}
