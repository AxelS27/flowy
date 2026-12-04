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

  // follow: the text is bottom-aligned, so older lines overflow off the top. That overflow is not
  // counted in the box's scrollHeight, so compare the text's own height with the box instead.
  useLayoutEffect(() => {
    if (mode !== "follow") {
      setOverflowing(false);
      return;
    }
    const box = boxRef.current;
    const text = textRef.current;
    if (!box || !text) return;
    const measure = () => setOverflowing(text.offsetHeight > box.clientHeight + 1);
    measure();
    // Overflow depends only on the text's height: the observer fires (before paint) whenever new
    // words or the pill's width animation change it, so the effect need not re-run per update.
    const observer = new ResizeObserver(measure);
    observer.observe(text);
    observer.observe(box);
    return () => observer.disconnect();
  }, [mode, lines]);

  // scroll: open at the end of the text.
  useLayoutEffect(() => {
    if (mode !== "scroll" || !boxRef.current) return;
    boxRef.current.scrollTop = boxRef.current.scrollHeight;
  }, [mode]);

  useEffect(() => () => {
    if (scrollIdleTimerRef.current) clearTimeout(scrollIdleTimerRef.current);
  }, []);

  const handleScroll = () => {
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

  if (mode === "scroll") {
    return (
      <div
        ref={boxRef}
        className={`island-transcript island-scroll${scrolling ? " is-scrolling" : ""}`}
        data-mode="scroll"
        style={{ height }}
        onScroll={handleScroll}
      >
        <div ref={textRef}>{body}</div>
      </div>
    );
  }

  return (
    <div ref={boxRef} className="island-transcript" data-mode="follow" style={{ height }}>
      <div ref={textRef}>{body}</div>
      {overflowing && <span className="island-transcript-ellipsis" aria-hidden="true">…</span>}
    </div>
  );
}
