import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api, type TtsEngineStatus } from "../api.js";
import { speechText } from "../lib/speechText.js";
import {
  chunkIndexForTime,
  estimateDurationSec,
  readTtsPrefs,
  resolveEffectiveTtsEngine,
  splitSpeechChunks,
  writeTtsPrefs,
  KOKORO_CHUNK_RAMP,
  TTS_PREFS_CHANGED_EVENT,
  type EffectiveTtsEngine,
  type SpeechChunk,
  type TtsPrefs,
} from "../lib/ttsPlayer.js";
import {
  computeNextScheduledStart,
  findMultiChannelTrimBounds,
} from "../lib/ttsAudio.js";
import {
  TtsAudioCache,
  clampPlaybackRateRatio,
  isPlaybackRateCompatible,
  nextPrefetchChunkIndex,
} from "../lib/ttsPrefetch.js";

interface InFlightPrefetch {
  index: number;
  voice: string | null;
  synthSpeed: number;
  jobId: string;
  controller: AbortController;
  promise: Promise<Blob>;
}

interface ScheduledWebAudioNode {
  index: number;
  node: AudioBufferSourceNode;
  buffer: AudioBuffer;
  synthSpeed: number;
  trimStartSec: number;
  trimDurationSec: number;
  playbackRate: number;
  startedAtCtxSec: number;
  endsAtCtxSec: number;
  segmentStartCtxSec: number;
  segmentStartTrimOffsetSec: number;
  finished: boolean;
}

function getAudioContextCtor(): typeof AudioContext | null {
  if (typeof window === "undefined") return null;
  const win = window as unknown as {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  return win.AudioContext ?? win.webkitAudioContext ?? null;
}

function extractBufferTrimBounds(buffer: AudioBuffer): { startSec: number; durationSec: number } {
  const channels: Float32Array[] = [];
  for (let c = 0; c < buffer.numberOfChannels; c += 1) {
    channels.push(buffer.getChannelData(c));
  }
  return findMultiChannelTrimBounds(channels, buffer.sampleRate);
}

export interface KokoroTtsStatusState {
  status: TtsEngineStatus | null;
  loading: boolean;
  busy: boolean;
  refresh: () => Promise<TtsEngineStatus | null>;
  start: () => Promise<TtsEngineStatus | null>;
  stop: () => Promise<TtsEngineStatus | null>;
}

export interface SpeechSynthesisState {
  supported: boolean;
  activeKey: string | null;
  speaking: boolean;
  /** True while Kokoro is synthesizing the current audio chunk. */
  synthesizing: boolean;
  /** True while the current reading is paused mid-playback. */
  paused: boolean;
  /** Honest inline error message from the active TTS engine, if any. */
  error: string | null;
  /** Engine currently active (or selected fallback) for playback. */
  activeEngine: EffectiveTtsEngine;
  /** Live Kokoro daemon status from `/api/tts/status`. */
  kokoroStatus: TtsEngineStatus | null;
  /** True while a Kokoro start/stop action is in flight. */
  kokoroBusy: boolean;
  /** Live playback rate (mirrors `prefs.defaultRate`). */
  rate: number;
  /** Real seconds elapsed so far at the current rate. */
  elapsedSec: number;
  /** Total estimated seconds of the current text at the current rate. */
  durationSec: number;
  /** Display title of the message being read (thread name). */
  title: string | null;
  /** Browser voices available for selection (kept fresh via voiceschanged). */
  voices: SpeechSynthesisVoice[];
  /** Live TTS settings, synced across components via the prefs-changed event. */
  prefs: TtsPrefs;
  speak: (key: string, rawMarkdown: string, title?: string) => void;
  stop: () => void;
  toggle: (key: string, rawMarkdown: string, title?: string) => void;
  pause: () => void;
  resume: () => void;
  togglePause: () => void;
  /** Jump ±deltaSec real seconds within the current reading, resuming seamlessly. */
  seekBy: (deltaSec: number) => void;
  setRate: (nextRate: number) => void;
  updatePrefs: (patch: Partial<TtsPrefs>) => void;
  refreshKokoro: () => Promise<TtsEngineStatus | null>;
  startKokoro: () => Promise<TtsEngineStatus | null>;
  stopKokoro: () => Promise<TtsEngineStatus | null>;
}

function synth(): SpeechSynthesis | null {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return null;
  return window.speechSynthesis;
}

function makeJobId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `tts-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function isOfflineKokoroError(err: unknown): boolean {
  if (err instanceof ApiError) {
    return err.status === 503 || err.status === 404 || err.json?.code === "kokoro_offline";
  }
  return err instanceof TypeError;
}

function formatTtsError(err: unknown): string {
  if (err instanceof ApiError) {
    const serverMsg = typeof err.json?.error === "string" ? err.json.error.trim() : "";
    if (serverMsg) return serverMsg;
    return `TTS request failed (HTTP ${err.status})`;
  }
  if (err instanceof Error && err.message.trim()) return err.message.trim();
  return "TTS playback failed";
}

const TTS_STATUS_CHANGED_EVENT = "noodlecup:tts-status-changed";

function emitKokoroStatusChanged(next: TtsEngineStatus): void {
  if (typeof window === "undefined" || typeof window.dispatchEvent !== "function") return;
  try {
    window.dispatchEvent(new CustomEvent<TtsEngineStatus>(TTS_STATUS_CHANGED_EVENT, { detail: next }));
  } catch {
    /* ignore */
  }
}

/**
 * Shared hook to probe and optionally start/stop the local Kokoro TTS daemon.
 * Performs one initial fetch and only polls briefly while `starting === true`.
 */
export function useKokoroTtsStatus(): KokoroTtsStatusState {
  const [status, setStatus] = useState<TtsEngineStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onExternal = (e: Event) => {
      const detail = (e as CustomEvent<TtsEngineStatus | undefined>).detail;
      if (detail && typeof detail === "object" && mountedRef.current) {
        setStatus(detail);
        setLoading(false);
      }
    };
    window.addEventListener(TTS_STATUS_CHANGED_EVENT, onExternal);
    return () => window.removeEventListener(TTS_STATUS_CHANGED_EVENT, onExternal);
  }, []);

  const refresh = useCallback(async (): Promise<TtsEngineStatus | null> => {
    try {
      const next = await api.ttsStatus();
      if (mountedRef.current) setStatus(next);
      emitKokoroStatusChanged(next);
      return next;
    } catch {
      if (mountedRef.current) {
        setStatus((prev) =>
          prev
            ? { ...prev, available: false, ready: false, starting: false }
            : null,
        );
      }
      return null;
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (!status?.starting || typeof window === "undefined") return;
    const id = window.setInterval(() => {
      void refresh();
    }, 1500);
    return () => window.clearInterval(id);
  }, [status?.starting, refresh]);

  const start = useCallback(async (): Promise<TtsEngineStatus | null> => {
    setBusy(true);
    try {
      const next = await api.startTtsDaemon();
      if (mountedRef.current) setStatus(next);
      emitKokoroStatusChanged(next);
      return next;
    } catch (err) {
      if (err instanceof ApiError && err.json?.status && typeof err.json.status === "object") {
        const fallbackStatus = err.json.status as TtsEngineStatus;
        if (mountedRef.current) setStatus(fallbackStatus);
        emitKokoroStatusChanged(fallbackStatus);
        return fallbackStatus;
      }
      if (mountedRef.current) {
        setStatus((prev) => (prev ? { ...prev, error: formatTtsError(err) } : null));
      }
      return null;
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }, []);

  const stop = useCallback(async (): Promise<TtsEngineStatus | null> => {
    setBusy(true);
    try {
      const res = await api.stopTtsDaemon();
      if (mountedRef.current) setStatus(res.status);
      emitKokoroStatusChanged(res.status);
      return res.status;
    } catch (err) {
      if (mountedRef.current) {
        setStatus((prev) => (prev ? { ...prev, error: formatTtsError(err) } : null));
      }
      return null;
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }, []);

  return { status, loading, busy, refresh, start, stop };
}

/** Load browser voices, keeping the list fresh via the `voiceschanged` event. */
export function useSpeechVoices(): SpeechSynthesisVoice[] {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  useEffect(() => {
    const s = synth();
    if (!s) return;
    const load = () => setVoices(s.getVoices());
    load();
    s.addEventListener("voiceschanged", load);
    return () => s.removeEventListener("voiceschanged", load);
  }, []);
  return voices;
}

/**
 * TTS settings state with live cross-component sync: any `writeTtsPrefs`
 * (from the player popover, the providers settings page, or anywhere else)
 * dispatches `noodlecup:tts-prefs-changed`, which updates every subscriber.
 */
export function useTtsPrefs(): [TtsPrefs, (patch: Partial<TtsPrefs>) => void] {
  const [prefs, setPrefs] = useState<TtsPrefs>(() => readTtsPrefs());
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onExternal = (e: Event) => {
      const detail = (e as CustomEvent<TtsPrefs | undefined>).detail;
      setPrefs(detail && typeof detail === "object" ? detail : readTtsPrefs());
    };
    window.addEventListener(TTS_PREFS_CHANGED_EVENT, onExternal);
    return () => window.removeEventListener(TTS_PREFS_CHANGED_EVENT, onExternal);
  }, []);
  const update = useCallback((patch: Partial<TtsPrefs>) => {
    writeTtsPrefs({ ...prefsRef.current, ...patch });
  }, []);
  return [prefs, update];
}

/**
 * Dual-engine TTS playback hook supporting local Kokoro-82M daemon audio
 * (via `/api/tts/synthesize` with Web Audio sample-accurate gapless scheduling,
 * silence trimming, progressive chunk ramping, and `HTMLAudioElement` fallback)
 * and browser Web Speech Synthesis, chunk-by-chunk for real ±15s seeking,
 * pause/resume, live timer, and playback speed control.
 */
export function useSpeechSynthesis(): SpeechSynthesisState {
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [paused, setPaused] = useState(false);
  const [synthesizing, setSynthesizing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [title, setTitle] = useState<string | null>(null);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [durationSec, setDurationSec] = useState(0);
  const [activeEngineState, setActiveEngineState] = useState<EffectiveTtsEngine>("none");

  const [prefs, updatePrefs] = useTtsPrefs();
  const voices = useSpeechVoices();
  const kokoro = useKokoroTtsStatus();
  const [rate, setRateState] = useState(prefs.defaultRate);

  const browserSupported = typeof window !== "undefined" && "speechSynthesis" in window;
  const kokoroReady = kokoro.status?.ready === true;
  const supported = kokoroReady || browserSupported;
  const resolvedEngine = resolveEffectiveTtsEngine(prefs, kokoroReady, browserSupported);

  const keyRef = useRef<string | null>(null);
  keyRef.current = activeKey;
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const rateRef = useRef(rate);
  rateRef.current = rate;
  const voiceUriRef = useRef<string | null>(prefs.voiceUri);
  const kokoroVoiceRef = useRef<string | null>(prefs.kokoroVoice);
  const kokoroReadyRef = useRef(kokoroReady);
  kokoroReadyRef.current = kokoroReady;
  const activeEngineRef = useRef<EffectiveTtsEngine>("none");
  const pausedRef = useRef(false);
  const elapsedRef = useRef(0);
  const offsetRef = useRef(0);
  const chunkStartRef = useRef(0);
  const chunkIndexRef = useRef(-1);
  const chunksRef = useRef<SpeechChunk[]>([]);
  const genRef = useRef(0);
  const voicesRef = useRef(voices);
  voicesRef.current = voices;

  // Kokoro Web Audio scheduler, HTMLAudioElement fallback, cache, prefetch & cancellation refs
  const audioCtxRef = useRef<AudioContext | null>(null);
  const activeNodesRef = useRef<ScheduledWebAudioNode[]>([]);
  const scheduledEndCtxSecRef = useRef(0);
  const decodingIndexRef = useRef<number | null>(null);
  const webAudioUnsupportedRef = useRef(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const blobUrlRef = useRef<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const jobIdRef = useRef<string | null>(null);
  const chunkSynthRateRef = useRef(1);
  const cacheRef = useRef<TtsAudioCache>(new TtsAudioCache());
  const prefetchRef = useRef<InFlightPrefetch | null>(null);

  const ensureAudioContext = useCallback((): AudioContext | null => {
    if (webAudioUnsupportedRef.current) return null;
    if (audioCtxRef.current && audioCtxRef.current.state !== "closed") {
      return audioCtxRef.current;
    }
    const Ctor = getAudioContextCtor();
    if (!Ctor) {
      webAudioUnsupportedRef.current = true;
      return null;
    }
    try {
      const ctx = new Ctor();
      audioCtxRef.current = ctx;
      return ctx;
    } catch {
      webAudioUnsupportedRef.current = true;
      return null;
    }
  }, []);

  const stopAllWebAudioNodes = useCallback(() => {
    const nodes = activeNodesRef.current;
    activeNodesRef.current = [];
    scheduledEndCtxSecRef.current = 0;
    decodingIndexRef.current = null;
    for (const entry of nodes) {
      entry.finished = true;
      entry.node.onended = null;
      try {
        entry.node.stop();
      } catch {
        /* noop */
      }
      try {
        entry.node.disconnect();
      } catch {
        /* noop */
      }
    }
  }, []);

  const revokeBlobUrl = useCallback(() => {
    if (blobUrlRef.current) {
      try {
        URL.revokeObjectURL(blobUrlRef.current);
      } catch {
        /* noop */
      }
      blobUrlRef.current = null;
    }
  }, []);

  const cancelPrefetch = useCallback((sendRemoteCancel: boolean) => {
    const pf = prefetchRef.current;
    prefetchRef.current = null;
    if (!pf) return;
    try {
      pf.controller.abort();
    } catch {
      /* noop */
    }
    if (sendRemoteCancel && pf.jobId) {
      void api.cancelTts(pf.jobId).catch(() => {});
    }
  }, []);

  const cancelKokoroInFlight = useCallback(
    (sendRemoteCancel: boolean, options?: { keepPrefetch?: boolean }) => {
      const controller = abortRef.current;
      abortRef.current = null;
      if (controller) {
        try {
          controller.abort();
        } catch {
          /* noop */
        }
      }
      const jobId = jobIdRef.current;
      jobIdRef.current = null;
      if (sendRemoteCancel && jobId) {
        void api.cancelTts(jobId).catch(() => {});
      }
      if (!options?.keepPrefetch) {
        cancelPrefetch(sendRemoteCancel);
      }
      stopAllWebAudioNodes();
      const audio = audioRef.current;
      if (audio) {
        try {
          audio.onended = null;
          audio.onerror = null;
          audio.onloadedmetadata = null;
          audio.pause();
          audio.removeAttribute("src");
          audio.load();
        } catch {
          /* noop */
        }
      }
      revokeBlobUrl();
      setSynthesizing(false);
    },
    [cancelPrefetch, revokeBlobUrl, stopAllWebAudioNodes],
  );

  const cancelAllEngines = useCallback(
    (sendRemoteCancel: boolean, options?: { keepPrefetch?: boolean }) => {
      cancelKokoroInFlight(sendRemoteCancel, options);
      try {
        synth()?.cancel();
      } catch {
        /* noop */
      }
    },
    [cancelKokoroInFlight],
  );

  const finishSession = useCallback(
    (preserveError = false) => {
      cancelPrefetch(true);
      cacheRef.current.clear();
      keyRef.current = null;
      activeEngineRef.current = "none";
      setActiveEngineState("none");
      setActiveKey(null);
      setPaused(false);
      pausedRef.current = false;
      setSynthesizing(false);
      setTitle(null);
      setElapsedSec(0);
      elapsedRef.current = 0;
      setDurationSec(0);
      chunksRef.current = [];
      chunkIndexRef.current = -1;
      if (!preserveError) setError(null);
    },
    [cancelPrefetch],
  );

  const stop = useCallback(() => {
    genRef.current += 1;
    cancelAllEngines(true);
    finishSession(false);
  }, [cancelAllEngines, finishSession]);

  const playBrowserChunkRef = useRef<(index: number, gen: number) => void>(() => {});
  const playKokoroChunkRef = useRef<(index: number, gen: number) => void>(() => {});

  const playBrowserChunk = useCallback(
    (index: number, gen: number) => {
      const s = synth();
      const chunk = chunksRef.current[index];
      if (!s || !chunk) return;
      activeEngineRef.current = "browser";
      setActiveEngineState("browser");
      setSynthesizing(false);
      chunkIndexRef.current = index;
      chunkStartRef.current = performance.now();
      const utter = new SpeechSynthesisUtterance(chunk.text);
      utter.rate = rateRef.current;
      const uri = voiceUriRef.current;
      const voice = uri ? voicesRef.current.find((v) => v.voiceURI === uri) : undefined;
      if (voice) utter.voice = voice;
      utter.onend = () => {
        if (genRef.current !== gen) return;
        const next = chunkIndexRef.current + 1;
        if (next < chunksRef.current.length) {
          offsetRef.current = elapsedRef.current;
          playBrowserChunkRef.current(next, gen);
        } else {
          finishSession(false);
        }
      };
      utter.onerror = (e: SpeechSynthesisErrorEvent) => {
        if (genRef.current !== gen) return;
        if (e.error === "canceled" || e.error === "interrupted") return;
        setError(`Browser speech error: ${e.error}`);
        finishSession(true);
      };
      try {
        s.speak(utter);
      } catch (err) {
        setError(formatTtsError(err));
        finishSession(true);
      }
    },
    [finishSession],
  );
  playBrowserChunkRef.current = playBrowserChunk;

  const ensureAudio = useCallback((): HTMLAudioElement => {
    if (!audioRef.current) {
      audioRef.current = new Audio();
    }
    return audioRef.current;
  }, []);

  const maybeScheduleLookaheadRef = useRef<
    (nextIndex: number, gen: number, blob: Blob, synthSpeed: number) => void
  >(() => {});
  const maybeScheduleCachedNextRef = useRef<(currentIndex: number, gen: number) => void>(() => {});

  const maybeStartPrefetch = useCallback(
    (currentIndex: number, gen: number) => {
      if (genRef.current !== gen || activeEngineRef.current !== "kokoro") return;
      const voice = kokoroVoiceRef.current;
      const currentRate = rateRef.current;
      const existing = prefetchRef.current;
      const targetIndex = nextPrefetchChunkIndex({
        currentIndex,
        totalChunks: chunksRef.current.length,
        paused: pausedRef.current,
        voice,
        rate: currentRate,
        cache: cacheRef.current,
        inFlightIndex: existing?.index ?? null,
        inFlightVoice: existing?.voice ?? null,
        inFlightSynthSpeed: existing?.synthSpeed ?? null,
      });
      if (targetIndex === null) return;
      const nextChunk = chunksRef.current[targetIndex];
      if (!nextChunk) return;

      if (existing) cancelPrefetch(true);

      const controller = new AbortController();
      const jobId = makeJobId();
      const synthSpeed = currentRate;
      const record: InFlightPrefetch = {
        index: targetIndex,
        voice,
        synthSpeed,
        jobId,
        controller,
        promise: null as unknown as Promise<Blob>,
      };
      const promise = api
        .synthesizeTts({
          text: nextChunk.text,
          ...(voice ? { voice } : {}),
          speed: synthSpeed,
          jobId,
          signal: controller.signal,
        })
        .then((blob) => {
          if (genRef.current === gen && !controller.signal.aborted) {
            cacheRef.current.set({ chunkIndex: targetIndex, voice, synthSpeed, blob });
            if (prefetchRef.current === record) prefetchRef.current = null;
            maybeScheduleLookaheadRef.current(targetIndex, gen, blob, synthSpeed);
            return blob;
          }
          if (prefetchRef.current === record) prefetchRef.current = null;
          return blob;
        });
      // Failure while chunk N is still playing must stay silent and never interrupt N.
      // Any caller awaiting `record.promise` after N ends still observes the rejection.
      void promise.catch(() => {
        if (prefetchRef.current === record) prefetchRef.current = null;
      });
      record.promise = promise;
      prefetchRef.current = record;
    },
    [cancelPrefetch],
  );

  const attachWebAudioOnEnded = useCallback(
    (entry: ScheduledWebAudioNode, gen: number) => {
      entry.node.onended = () => {
        if (entry.finished || genRef.current !== gen) return;
        entry.finished = true;
        try {
          entry.node.disconnect();
        } catch {
          /* noop */
        }
        const remaining = activeNodesRef.current.filter((n) => n !== entry);
        activeNodesRef.current = remaining;

        const duration = estimateDurationSec(chunksRef.current, rateRef.current);
        const playedWall = Math.max(0, entry.endsAtCtxSec - entry.startedAtCtxSec);
        offsetRef.current = Math.min(offsetRef.current + playedWall, duration);
        elapsedRef.current = Math.max(elapsedRef.current, offsetRef.current);
        setElapsedSec(elapsedRef.current);

        const nextIndex = entry.index + 1;
        if (nextIndex >= chunksRef.current.length) {
          if (remaining.length === 0) finishSession(false);
          return;
        }

        const alreadyScheduled = remaining.some((n) => n.index === nextIndex && !n.finished);
        if (alreadyScheduled) {
          // Chunk N+1 is already playing seamlessly on the hardware clock:
          // advance tracking and only now start prefetching chunk N+2.
          chunkIndexRef.current = nextIndex;
          setSynthesizing(false);
          maybeStartPrefetch(nextIndex, gen);
          maybeScheduleCachedNextRef.current(nextIndex, gen);
        } else {
          playKokoroChunkRef.current(nextIndex, gen);
        }
      };
    },
    [finishSession, maybeStartPrefetch],
  );

  const scheduleWebAudioBuffer = useCallback(
    (
      ctx: AudioContext,
      index: number,
      gen: number,
      buffer: AudioBuffer,
      synthSpeed: number,
      trim: { startSec: number; durationSec: number },
    ): ScheduledWebAudioNode => {
      const node = ctx.createBufferSource();
      node.buffer = buffer;
      const playbackRate = clampPlaybackRateRatio(rateRef.current, synthSpeed);
      node.playbackRate.value = playbackRate;
      node.connect(ctx.destination);

      const when = computeNextScheduledStart(ctx.currentTime, scheduledEndCtxSecRef.current);
      const wallDuration = trim.durationSec / playbackRate;
      const endsAtCtxSec = when + wallDuration;

      const entry: ScheduledWebAudioNode = {
        index,
        node,
        buffer,
        synthSpeed,
        trimStartSec: trim.startSec,
        trimDurationSec: trim.durationSec,
        playbackRate,
        startedAtCtxSec: when,
        endsAtCtxSec,
        segmentStartCtxSec: when,
        segmentStartTrimOffsetSec: 0,
        finished: false,
      };
      attachWebAudioOnEnded(entry, gen);
      node.start(when, trim.startSec, trim.durationSec);
      activeNodesRef.current.push(entry);
      scheduledEndCtxSecRef.current = endsAtCtxSec;
      return entry;
    },
    [attachWebAudioOnEnded],
  );

  const maybeScheduleLookahead = useCallback(
    (nextIndex: number, gen: number, blob: Blob, synthSpeed: number) => {
      if (genRef.current !== gen || pausedRef.current || activeEngineRef.current !== "kokoro") return;
      if (nextIndex < 0 || nextIndex >= chunksRef.current.length) return;
      if (activeNodesRef.current.length === 0) return;
      if (activeNodesRef.current.some((n) => !n.finished && n.index === nextIndex)) return;
      if (!activeNodesRef.current.some((n) => !n.finished && n.index === nextIndex - 1)) return;
      if (decodingIndexRef.current === nextIndex) return;

      const ctx = ensureAudioContext();
      if (!ctx) return;

      decodingIndexRef.current = nextIndex;
      void blob
        .arrayBuffer()
        .then((arrayBuf) => ctx.decodeAudioData(arrayBuf))
        .then((buffer) => {
          if (decodingIndexRef.current === nextIndex) decodingIndexRef.current = null;
          if (genRef.current !== gen || pausedRef.current || activeEngineRef.current !== "kokoro") return;
          if (activeNodesRef.current.some((n) => !n.finished && n.index === nextIndex)) return;
          if (!activeNodesRef.current.some((n) => !n.finished && n.index === nextIndex - 1)) return;
          const trim = extractBufferTrimBounds(buffer);
          scheduleWebAudioBuffer(ctx, nextIndex, gen, buffer, synthSpeed, trim);
        })
        .catch(() => {
          // Keep blob in cache so primary playback falls back to HTMLAudioElement cleanly.
          if (decodingIndexRef.current === nextIndex) decodingIndexRef.current = null;
        });
    },
    [ensureAudioContext, scheduleWebAudioBuffer],
  );
  maybeScheduleLookaheadRef.current = maybeScheduleLookahead;

  const maybeScheduleCachedNext = useCallback(
    (currentIndex: number, gen: number) => {
      const nextIndex = currentIndex + 1;
      if (nextIndex >= chunksRef.current.length) return;
      const cached = cacheRef.current.get(nextIndex, kokoroVoiceRef.current, rateRef.current);
      if (cached) {
        maybeScheduleLookahead(nextIndex, gen, cached.blob, cached.synthSpeed);
      }
    },
    [maybeScheduleLookahead],
  );
  maybeScheduleCachedNextRef.current = maybeScheduleCachedNext;

  const attachAndPlayKokoroBlob = useCallback(
    (index: number, gen: number, blob: Blob, synthSpeed: number) => {
      if (genRef.current !== gen) return;
      const blobUrl = URL.createObjectURL(blob);
      revokeBlobUrl();
      blobUrlRef.current = blobUrl;
      chunkSynthRateRef.current = synthSpeed;

      const audio = ensureAudio();
      audio.src = blobUrl;
      audio.playbackRate = clampPlaybackRateRatio(rateRef.current, synthSpeed);
      setSynthesizing(false);

      audio.onended = () => {
        if (genRef.current !== gen) return;
        revokeBlobUrl();
        const next = chunkIndexRef.current + 1;
        if (next < chunksRef.current.length) {
          offsetRef.current = elapsedRef.current;
          playKokoroChunkRef.current(next, gen);
        } else {
          finishSession(false);
        }
      };

      audio.onerror = () => {
        if (genRef.current !== gen) return;
        revokeBlobUrl();
        setError("Audio playback failed");
        finishSession(true);
      };

      if (pausedRef.current) return;

      chunkStartRef.current = performance.now();
      void audio
        .play()
        .then(() => {
          if (genRef.current !== gen || pausedRef.current) return;
          maybeStartPrefetch(index, gen);
        })
        .catch((playErr: unknown) => {
          if (genRef.current !== gen) return;
          revokeBlobUrl();
          cancelPrefetch(true);
          if (
            prefsRef.current.engine === "auto" &&
            synth() !== null &&
            voicesRef.current.length > 0
          ) {
            playBrowserChunkRef.current(index, gen);
            return;
          }
          setError(formatTtsError(playErr));
          finishSession(true);
        });
    },
    [cancelPrefetch, ensureAudio, finishSession, maybeStartPrefetch, revokeBlobUrl],
  );

  const playKokoroBlob = useCallback(
    (index: number, gen: number, blob: Blob, synthSpeed: number) => {
      if (genRef.current !== gen) return;
      const ctx = ensureAudioContext();
      if (!ctx) {
        attachAndPlayKokoroBlob(index, gen, blob, synthSpeed);
        return;
      }

      if (pausedRef.current) {
        setSynthesizing(false);
        return;
      }

      const startDecode = () => {
        if (genRef.current !== gen || pausedRef.current) return;
        decodingIndexRef.current = index;
        void blob
          .arrayBuffer()
          .then((arrayBuf) => ctx.decodeAudioData(arrayBuf))
          .then((buffer) => {
            if (decodingIndexRef.current === index) decodingIndexRef.current = null;
            if (genRef.current !== gen || pausedRef.current || activeEngineRef.current !== "kokoro") return;
            stopAllWebAudioNodes();
            const trim = extractBufferTrimBounds(buffer);
            chunkSynthRateRef.current = synthSpeed;
            chunkIndexRef.current = index;
            setSynthesizing(false);
            scheduleWebAudioBuffer(ctx, index, gen, buffer, synthSpeed, trim);
            maybeStartPrefetch(index, gen);
            maybeScheduleCachedNext(index, gen);
          })
          .catch(() => {
            if (decodingIndexRef.current === index) decodingIndexRef.current = null;
            if (genRef.current !== gen) return;
            stopAllWebAudioNodes();
            attachAndPlayKokoroBlob(index, gen, blob, synthSpeed);
          });
      };

      if (ctx.state === "suspended") {
        void ctx
          .resume()
          .then(startDecode)
          .catch(() => {
            if (genRef.current !== gen) return;
            attachAndPlayKokoroBlob(index, gen, blob, synthSpeed);
          });
        return;
      }
      startDecode();
    },
    [
      attachAndPlayKokoroBlob,
      ensureAudioContext,
      maybeScheduleCachedNext,
      maybeStartPrefetch,
      scheduleWebAudioBuffer,
      stopAllWebAudioNodes,
    ],
  );

  const applyKokoroRateChange = useCallback(
    (safeRate: number): boolean => {
      if (keyRef.current === null || activeEngineRef.current !== "kokoro") return false;
      const nodes = activeNodesRef.current;
      const ctx = audioCtxRef.current;
      if (nodes.length > 0 && ctx) {
        const now = ctx.currentTime;
        let cursorEnd = now;
        for (const entry of nodes) {
          if (entry.finished) continue;
          const nextRatio = clampPlaybackRateRatio(safeRate, entry.synthSpeed);
          if (entry.startedAtCtxSec <= now) {
            const elapsedInSeg = Math.max(0, now - entry.segmentStartCtxSec);
            const playedTrimSec = Math.min(
              entry.trimDurationSec,
              entry.segmentStartTrimOffsetSec + elapsedInSeg * entry.playbackRate,
            );
            const remainingTrimSec = Math.max(0, entry.trimDurationSec - playedTrimSec);
            entry.segmentStartTrimOffsetSec = playedTrimSec;
            entry.segmentStartCtxSec = now;
            entry.playbackRate = nextRatio;
            entry.node.playbackRate.value = nextRatio;
            entry.endsAtCtxSec = now + remainingTrimSec / nextRatio;
            cursorEnd = entry.endsAtCtxSec;
          } else {
            entry.node.onended = null;
            try {
              entry.node.stop();
            } catch {
              /* noop */
            }
            try {
              entry.node.disconnect();
            } catch {
              /* noop */
            }
            const nextNode = ctx.createBufferSource();
            nextNode.buffer = entry.buffer;
            nextNode.playbackRate.value = nextRatio;
            nextNode.connect(ctx.destination);
            const when = computeNextScheduledStart(now, cursorEnd);
            const endsAtCtxSec = when + entry.trimDurationSec / nextRatio;
            entry.node = nextNode;
            entry.playbackRate = nextRatio;
            entry.startedAtCtxSec = when;
            entry.endsAtCtxSec = endsAtCtxSec;
            entry.segmentStartCtxSec = when;
            entry.segmentStartTrimOffsetSec = 0;
            attachWebAudioOnEnded(entry, genRef.current);
            nextNode.start(when, entry.trimStartSec, entry.trimDurationSec);
            cursorEnd = endsAtCtxSec;
          }
        }
        scheduledEndCtxSecRef.current = cursorEnd;
        return true;
      }

      const audio = audioRef.current;
      if (audio && blobUrlRef.current) {
        audio.playbackRate = clampPlaybackRateRatio(safeRate, chunkSynthRateRef.current);
        return true;
      }
      return false;
    },
    [attachWebAudioOnEnded],
  );

  const playKokoroChunk = useCallback(
    (index: number, gen: number) => {
      const chunk = chunksRef.current[index];
      if (!chunk) return;
      const voice = kokoroVoiceRef.current;
      const currentRate = rateRef.current;

      const pf = prefetchRef.current;
      const matchingPrefetch =
        pf &&
        pf.index === index &&
        pf.voice === voice &&
        isPlaybackRateCompatible(currentRate, pf.synthSpeed)
          ? pf
          : null;

      cancelKokoroInFlight(true, { keepPrefetch: matchingPrefetch !== null });
      activeEngineRef.current = "kokoro";
      setActiveEngineState("kokoro");
      chunkIndexRef.current = index;
      chunkStartRef.current = performance.now();
      setError(null);

      // 1. Cache hit: play immediately with zero HTTP request and zero spinner.
      const cached = cacheRef.current.get(index, voice, currentRate);
      if (cached) {
        if (matchingPrefetch) cancelPrefetch(true);
        playKokoroBlob(index, gen, cached.blob, cached.synthSpeed);
        return;
      }

      // 2. In-flight prefetch reuse (avoid double synthesis) or 3. fresh fetch.
      let controller: AbortController;
      let jobId: string;
      let synthSpeed: number;
      let blobPromise: Promise<Blob>;

      if (matchingPrefetch) {
        prefetchRef.current = null;
        controller = matchingPrefetch.controller;
        jobId = matchingPrefetch.jobId;
        synthSpeed = matchingPrefetch.synthSpeed;
        blobPromise = matchingPrefetch.promise;
      } else {
        controller = new AbortController();
        jobId = makeJobId();
        synthSpeed = currentRate;
        blobPromise = api.synthesizeTts({
          text: chunk.text,
          ...(voice ? { voice } : {}),
          speed: synthSpeed,
          jobId,
          signal: controller.signal,
        });
      }

      abortRef.current = controller;
      jobIdRef.current = jobId;
      setSynthesizing(true);

      void blobPromise
        .then((blob) => {
          if (genRef.current !== gen || controller.signal.aborted) return;
          cacheRef.current.set({ chunkIndex: index, voice, synthSpeed, blob });
          playKokoroBlob(index, gen, blob, synthSpeed);
        })
        .catch((err: unknown) => {
          if (genRef.current !== gen || controller.signal.aborted) return;
          setSynthesizing(false);
          if (
            prefsRef.current.engine === "auto" &&
            isOfflineKokoroError(err) &&
            synth() !== null &&
            voicesRef.current.length > 0
          ) {
            cancelPrefetch(true);
            playBrowserChunkRef.current(index, gen);
            return;
          }
          setError(formatTtsError(err));
          finishSession(true);
        })
        .finally(() => {
          if (abortRef.current === controller) abortRef.current = null;
          if (jobIdRef.current === jobId) jobIdRef.current = null;
        });
    },
    [cancelKokoroInFlight, cancelPrefetch, finishSession, playKokoroBlob],
  );
  playKokoroChunkRef.current = playKokoroChunk;

  const playChunk = useCallback(
    (index: number, gen: number, engine: EffectiveTtsEngine) => {
      if (engine === "kokoro") {
        playKokoroChunkRef.current(index, gen);
      } else if (engine === "browser") {
        playBrowserChunkRef.current(index, gen);
      }
    },
    [],
  );

  const restartCurrentChunk = useCallback(() => {
    if (keyRef.current === null) return;
    const index = chunkIndexRef.current;
    if (index < 0 || index >= chunksRef.current.length) return;
    const engine = activeEngineRef.current;
    if (engine === "none") return;
    const gen = ++genRef.current;
    cancelAllEngines(true);
    chunkStartRef.current = performance.now();
    if (pausedRef.current) return;
    playChunk(index, gen, engine);
  }, [cancelAllEngines, playChunk]);

  const speak = useCallback(
    (key: string, rawMarkdown: string, nextTitle?: string) => {
      const targetEngine = resolveEffectiveTtsEngine(
        prefsRef.current,
        kokoroReadyRef.current,
        browserSupported,
      );
      if (targetEngine === "none") {
        setError(
          prefsRef.current.engine === "kokoro"
            ? "Kokoro TTS daemon is not running"
            : "No TTS engine is available",
        );
        return;
      }
      const text = speechText(rawMarkdown);
      if (!text) return;
      const chunks =
        targetEngine === "kokoro"
          ? splitSpeechChunks(text, { chunkMaxWordsSchedule: KOKORO_CHUNK_RAMP })
          : splitSpeechChunks(text);
      if (chunks.length === 0) return;

      const gen = ++genRef.current;
      cancelAllEngines(true);
      cacheRef.current.clear();
      if (targetEngine === "kokoro") {
        // Lazily create/resume inside the user gesture so autoplay policy allows playback.
        const ctx = ensureAudioContext();
        if (ctx && ctx.state === "suspended") {
          void ctx.resume().catch(() => {});
        }
      }
      chunksRef.current = chunks;
      chunkIndexRef.current = -1;
      offsetRef.current = 0;
      elapsedRef.current = 0;
      setElapsedSec(0);
      setDurationSec(estimateDurationSec(chunks, rateRef.current));
      setTitle(nextTitle ?? null);
      setError(null);
      pausedRef.current = false;
      setPaused(false);
      keyRef.current = key;
      setActiveKey(key);
      playChunk(0, gen, targetEngine);
    },
    [browserSupported, cancelAllEngines, ensureAudioContext, playChunk],
  );

  const toggle = useCallback(
    (key: string, rawMarkdown: string, nextTitle?: string) => {
      if (keyRef.current === key) stop();
      else speak(key, rawMarkdown, nextTitle);
    },
    [speak, stop],
  );

  const pause = useCallback(() => {
    if (keyRef.current === null || pausedRef.current) return;
    const duration = estimateDurationSec(chunksRef.current, rateRef.current);
    if (activeEngineRef.current === "kokoro") {
      const ctx = audioCtxRef.current;
      const activeNode = activeNodesRef.current.find((n) => !n.finished);
      if (ctx && activeNode) {
        elapsedRef.current = Math.min(
          offsetRef.current + Math.max(0, ctx.currentTime - activeNode.startedAtCtxSec),
          duration,
        );
        setElapsedSec(elapsedRef.current);
        void ctx.suspend().catch(() => {});
      } else {
        const audio = audioRef.current;
        if (audio) {
          elapsedRef.current = Math.min(offsetRef.current + audio.currentTime, duration);
          setElapsedSec(elapsedRef.current);
          try {
            audio.pause();
          } catch {
            /* noop */
          }
        }
      }
    } else {
      const s = synth();
      elapsedRef.current = Math.min(
        offsetRef.current + (performance.now() - chunkStartRef.current) / 1000,
        duration,
      );
      setElapsedSec(elapsedRef.current);
      try {
        s?.pause();
      } catch {
        /* noop */
      }
    }
    pausedRef.current = true;
    setPaused(true);
  }, []);

  const resume = useCallback(() => {
    if (keyRef.current === null || !pausedRef.current) return;
    chunkStartRef.current = performance.now();
    pausedRef.current = false;
    setPaused(false);

    if (activeEngineRef.current === "kokoro") {
      const currentGen = genRef.current;
      const currentIndex = chunkIndexRef.current;
      const ctx = audioCtxRef.current;
      const hasWebAudioNodes = activeNodesRef.current.some((n) => !n.finished);
      if (ctx && hasWebAudioNodes) {
        void ctx
          .resume()
          .then(() => {
            if (genRef.current !== currentGen || pausedRef.current) return;
            maybeStartPrefetch(currentIndex, currentGen);
            maybeScheduleCachedNext(currentIndex, currentGen);
          })
          .catch((err: unknown) => {
            if (genRef.current !== currentGen) return;
            setError(formatTtsError(err));
            finishSession(true);
          });
        return;
      }

      const audio = audioRef.current;
      if (audio && blobUrlRef.current) {
        // Do NOT overwrite offsetRef here: audio.currentTime already retains
        // the elapsed offset inside the paused chunk.
        void audio
          .play()
          .then(() => {
            if (genRef.current !== currentGen || pausedRef.current) return;
            maybeStartPrefetch(currentIndex, currentGen);
          })
          .catch((err: unknown) => {
            if (genRef.current !== currentGen) return;
            setError(formatTtsError(err));
            finishSession(true);
          });
      } else {
        offsetRef.current = elapsedRef.current;
        playKokoroChunkRef.current(currentIndex, currentGen);
      }
    } else {
      offsetRef.current = elapsedRef.current;
      const s = synth();
      if (!s) return;
      if (!s.speaking) {
        playBrowserChunkRef.current(chunkIndexRef.current, genRef.current);
      } else {
        try {
          s.resume();
        } catch {
          /* noop */
        }
      }
    }
  }, [finishSession, maybeScheduleCachedNext, maybeStartPrefetch]);

  const togglePause = useCallback(() => {
    if (pausedRef.current) resume();
    else pause();
  }, [pause, resume]);

  const seekBy = useCallback(
    (deltaSec: number) => {
      if (keyRef.current === null) return;
      const chunks = chunksRef.current;
      if (chunks.length === 0) return;
      const engine = activeEngineRef.current;
      if (engine === "none") return;

      const duration = estimateDurationSec(chunks, rateRef.current);
      const target = Math.min(Math.max(0, elapsedRef.current + deltaSec), duration);
      const index = chunkIndexForTime(chunks, target * rateRef.current);
      if (index < 0) return;

      const pf = prefetchRef.current;
      const keepPrefetch =
        engine === "kokoro" &&
        pf !== null &&
        pf.index === index &&
        pf.voice === kokoroVoiceRef.current &&
        isPlaybackRateCompatible(rateRef.current, pf.synthSpeed);

      const gen = ++genRef.current;
      cancelAllEngines(true, { keepPrefetch });
      elapsedRef.current = target;
      setElapsedSec(target);
      chunkIndexRef.current = index;
      offsetRef.current = target;
      chunkStartRef.current = performance.now();
      if (!pausedRef.current) playChunk(index, gen, engine);
    },
    [cancelAllEngines, playChunk],
  );

  const setRate = useCallback(
    (nextRate: number) => {
      const safeRate = Number.isFinite(nextRate) && nextRate > 0 ? nextRate : 1;
      rateRef.current = safeRate;
      setRateState(safeRate);
      setDurationSec(estimateDurationSec(chunksRef.current, safeRate));
      writeTtsPrefs({ ...prefsRef.current, defaultRate: safeRate });

      if (applyKokoroRateChange(safeRate)) return;
      restartCurrentChunk();
    },
    [applyKokoroRateChange, restartCurrentChunk],
  );

  // Live-sync rate & voice preference changes made anywhere into an in-flight reading.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onPrefsChanged = (e: Event) => {
      const detail = (e as CustomEvent<TtsPrefs | undefined>).detail;
      const next = detail && typeof detail === "object" ? detail : readTtsPrefs();
      let restart = false;

      if (next.defaultRate !== rateRef.current) {
        rateRef.current = next.defaultRate;
        setRateState(next.defaultRate);
        setDurationSec(estimateDurationSec(chunksRef.current, next.defaultRate));
        if (!applyKokoroRateChange(next.defaultRate)) {
          restart = true;
        }
      }
      if ((next.voiceUri ?? null) !== voiceUriRef.current) {
        voiceUriRef.current = next.voiceUri ?? null;
        if (activeEngineRef.current === "browser") restart = true;
      }
      if ((next.kokoroVoice ?? null) !== kokoroVoiceRef.current) {
        kokoroVoiceRef.current = next.kokoroVoice ?? null;
        cancelPrefetch(true);
        cacheRef.current.clear();
        if (activeEngineRef.current === "kokoro") restart = true;
      }
      if (restart) restartCurrentChunk();
    };
    window.addEventListener(TTS_PREFS_CHANGED_EVENT, onPrefsChanged);
    return () => window.removeEventListener(TTS_PREFS_CHANGED_EVENT, onPrefsChanged);
  }, [applyKokoroRateChange, cancelPrefetch, restartCurrentChunk]);

  // Live timer: advances elapsedSec every 250ms while playing.
  useEffect(() => {
    if (activeKey === null || paused || typeof window === "undefined") return;
    const id = window.setInterval(() => {
      const duration = estimateDurationSec(chunksRef.current, rateRef.current);
      if (activeEngineRef.current === "kokoro") {
        const ctx = audioCtxRef.current;
        const activeNode = activeNodesRef.current.find((n) => !n.finished);
        if (ctx && activeNode && ctx.state === "running") {
          const elapsed = Math.min(
            offsetRef.current + Math.max(0, ctx.currentTime - activeNode.startedAtCtxSec),
            duration,
          );
          elapsedRef.current = elapsed;
          setElapsedSec(elapsed);
          return;
        }
        const audio = audioRef.current;
        if (!audio || audio.paused || synthesizing) return;
        const elapsed = Math.min(offsetRef.current + audio.currentTime, duration);
        elapsedRef.current = elapsed;
        setElapsedSec(elapsed);
        return;
      }
      const s = synth();
      if (!s || s.paused) return;
      const elapsed = Math.min(offsetRef.current + (performance.now() - chunkStartRef.current) / 1000, duration);
      elapsedRef.current = elapsed;
      setElapsedSec(elapsed);
    }, 250);
    return () => window.clearInterval(id);
  }, [activeKey, paused, synthesizing]);

  // Cancel speech, revoke audio resources & close AudioContext cleanly on unmount.
  useEffect(
    () => () => {
      genRef.current += 1;
      cancelAllEngines(true);
      const ctx = audioCtxRef.current;
      audioCtxRef.current = null;
      if (ctx && ctx.state !== "closed") {
        void ctx.close().catch(() => {});
      }
    },
    [cancelAllEngines],
  );

  return {
    supported,
    activeKey,
    speaking: activeKey !== null,
    synthesizing,
    paused,
    error,
    activeEngine: activeKey !== null ? activeEngineState : resolvedEngine,
    kokoroStatus: kokoro.status,
    kokoroBusy: kokoro.busy,
    rate,
    elapsedSec,
    durationSec,
    title,
    voices,
    prefs,
    speak,
    stop,
    toggle,
    pause,
    resume,
    togglePause,
    seekBy,
    setRate,
    updatePrefs,
    refreshKokoro: kokoro.refresh,
    startKokoro: kokoro.start,
    stopKokoro: kokoro.stop,
  };
}
