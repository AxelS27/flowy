import { useState, useEffect } from "react";
import { DynamicIsland } from "../components";
import { Routine, IslandState, IslandTranscript } from "../types";
import type { SttErrorCode } from "../types/stt";

export function IslandOverlayView() {
  const [islandState, setIslandState] = useState<IslandState>("idle");
  const [activeRoutine, setActiveRoutine] = useState<Routine | null>(null);
  const [candidates, setCandidates] = useState<Routine[]>([]);
  const [subtitle, setSubtitle] = useState<string | undefined>(undefined);
  const [externalError, setExternalError] = useState<string | undefined>(undefined);
  const [externalErrorCode, setExternalErrorCode] = useState<SttErrorCode | null | undefined>(undefined);
  const [transcript, setTranscript] = useState<IslandTranscript | undefined>(undefined);
  const [latencyMs, setLatencyMs] = useState<number | null | undefined>(undefined);
  const [elapsedMs, setElapsedMs] = useState<number | undefined>(undefined);
  const [audioLevels, setAudioLevels] = useState<number[] | undefined>(undefined);

  useEffect(() => {
    const api = window.electronAPI;
    if (!api) return;

    const cleanupActivate = api.onIslandActivate?.((incomingRoutine: Routine | null) => {
      setActiveRoutine(incomingRoutine);
      setCandidates([]);
      setSubtitle(undefined);
      setExternalError(undefined);
      setExternalErrorCode(undefined);
      setTranscript(undefined);
      setLatencyMs(undefined);
      setElapsedMs(undefined);
      setAudioLevels(undefined);
      setIslandState("executing");
    });

    const cleanupSync = api.onIslandSync?.((payload) => {
      const nextState = (payload.state as IslandState) || "idle";
      setIslandState(nextState);
      if (nextState !== "listening" && nextState !== "paused") setAudioLevels(undefined);
      if (payload.routine !== undefined) setActiveRoutine(payload.routine);
      setCandidates(payload.candidates || []);
      setSubtitle(payload.subtitle);
      setExternalError(payload.error);
      setExternalErrorCode(payload.errorCode);
      setTranscript(payload.transcript);
      setLatencyMs(payload.latencyMs);
      setElapsedMs(payload.elapsedMs);
    });

    const cleanupAudioLevels = api.onIslandAudioLevels?.((levels) => {
      setAudioLevels(levels);
    });

    return () => {
      cleanupActivate?.();
      cleanupSync?.();
      cleanupAudioLevels?.();
    };
  }, []);

  return (
    <div className="w-screen h-screen bg-transparent flex items-start justify-center pt-0 select-none overflow-hidden">
      <DynamicIsland
        activeRoutine={activeRoutine}
        candidates={candidates}
        state={islandState}
        subtitle={subtitle}
        externalError={externalError}
        externalErrorCode={externalErrorCode}
        transcript={transcript}
        latencyMs={latencyMs}
        elapsedMs={elapsedMs}
        audioLevels={audioLevels}
        onStartVoice={() => window.electronAPI?.sendIslandAction?.("start-voice")}
        onStopListening={() => window.electronAPI?.sendIslandAction?.("stop-listening")}
        onCancelVoice={() => window.electronAPI?.sendIslandAction?.("cancel-voice")}
        onUseCapturedText={() => window.electronAPI?.sendIslandAction?.("use-captured-text")}
        onDiscardCapturedText={() => window.electronAPI?.sendIslandAction?.("discard-captured-text")}
        onSelectCandidate={(routine) =>
          window.electronAPI?.sendIslandAction?.(`select-routine:${routine.id}`)
        }
        onStateChange={(s) => {
          setIslandState(s);
        }}
        isStandaloneWindow={true}
      />
    </div>
  );
}
