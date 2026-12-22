import { useCallback, useEffect, useRef, useState } from "react";
import { speechText } from "../lib/speechText.js";
import {
  chunkIndexForTime,
  estimateDurationSec,
  readTtsPrefs,
  splitSpeechChunks,
  writeTtsPrefs,
  TTS_PREFS_CHANGED_EVENT,
  type SpeechChunk,
  type TtsPrefs,
} from "../lib/ttsPlayer.js";

export interface SpeechSynthesisState {
  supported: boolean;
  activeKey: string | null;
  speaking: boolean;
  /** True while the current reading is paused mid-playback. */
  paused: boolean;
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
}

function synth(): SpeechSynthesis | null {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return null;
  return window.speechSynthesis;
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
 * Web Speech Synthesis hook: one message at a time, played chunk-by-chunk
 * (sentence/clause sized) so the floating player can offer real ±15s
 * seeking, pause/resume, a live timer and playback speed — backward
 * compatible with the original play/stop toggle API.
 */
export function useSpeechSynthesis(): SpeechSynthesisState {
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [paused, setPaused] = useState(false);
  const [title, setTitle] = useState<string | null>(null);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [durationSec, setDurationSec] = useState(0);
  const [prefs, updatePrefs] = useTtsPrefs();
  const voices = useSpeechVoices();
  const [rate, setRateState] = useState(prefs.defaultRate);

  const supported = typeof window !== "undefined" && "speechSynthesis" in window;

  const keyRef = useRef<string | null>(null);
  keyRef.current = activeKey;
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const rateRef = useRef(rate);
  rateRef.current = rate;
  const voiceUriRef = useRef<string | null>(prefs.voiceUri);
  const pausedRef = useRef(false);
  const elapsedRef = useRef(0);
  /** Real seconds accumulated before the current chunk started. */
  const offsetRef = useRef(0);
  /** performance.now() timestamp of the current chunk's start. */
  const chunkStartRef = useRef(0);
  const chunkIndexRef = useRef(-1);
  const chunksRef = useRef<SpeechChunk[]>([]);
  /** Playback generation: stale utterance callbacks from cancelled sessions are ignored. */
  const genRef = useRef(0);
  const voicesRef = useRef(voices);
  voicesRef.current = voices;

  const finishSession = useCallback(() => {
    keyRef.current = null;
    setActiveKey(null);
    setPaused(false);
    pausedRef.current = false;
    setTitle(null);
    setElapsedSec(0);
    elapsedRef.current = 0;
    setDurationSec(0);
    chunksRef.current = [];
    chunkIndexRef.current = -1;
  }, []);

  const stop = useCallback(() => {
    genRef.current += 1;
    try {
      synth()?.cancel();
    } catch {
      /* noop */
    }
    finishSession();
  }, [finishSession]);

  // Indirection lets the chunk-advance callback call playChunk without a
  // self-referencing useCallback (playChunk only touches refs + finishSession,
  // so the latest instance is always safe to invoke).
  const playChunkRef = useRef<(index: number, gen: number) => void>(() => {});

  const playChunk = useCallback(
    (index: number, gen: number) => {
      const s = synth();
      const chunk = chunksRef.current[index];
      if (!s || !chunk) return;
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
          playChunkRef.current(next, gen);
        } else {
          finishSession();
        }
      };
      utter.onerror = (e: SpeechSynthesisErrorEvent) => {
        if (genRef.current !== gen) return;
        // Expected noise from cancel()/seek(): not a real failure.
        if (e.error === "canceled" || e.error === "interrupted") return;
        finishSession();
      };
      try {
        s.speak(utter);
      } catch {
        finishSession();
      }
    },
    [finishSession],
  );
  playChunkRef.current = playChunk;

  /** Cancel the engine and restart the current chunk (rate/voice change), keeping elapsed time. */
  const restartCurrentChunk = useCallback(() => {
    const s = synth();
    if (!s || keyRef.current === null) return;
    const index = chunkIndexRef.current;
    if (index < 0 || index >= chunksRef.current.length) return;
    const gen = ++genRef.current;
    try {
      s.cancel();
    } catch {
      /* noop */
    }
    chunkStartRef.current = performance.now();
    // Stay paused: resume() re-speaks the current chunk from this position.
    if (pausedRef.current) return;
    playChunkRef.current(index, gen);
  }, []);

  const speak = useCallback((key: string, rawMarkdown: string, nextTitle?: string) => {
    const s = synth();
    if (!s) return;
    const text = speechText(rawMarkdown);
    if (!text) return;
    const chunks = splitSpeechChunks(text);
    if (chunks.length === 0) return;
    const gen = ++genRef.current;
    try {
      s.cancel();
    } catch {
      /* noop */
    }
    chunksRef.current = chunks;
    chunkIndexRef.current = -1;
    offsetRef.current = 0;
    elapsedRef.current = 0;
    setElapsedSec(0);
    setDurationSec(estimateDurationSec(chunks, rateRef.current));
    setTitle(nextTitle ?? null);
    pausedRef.current = false;
    setPaused(false);
    keyRef.current = key;
    setActiveKey(key);
    playChunkRef.current(0, gen);
  }, []);

  const toggle = useCallback(
    (key: string, rawMarkdown: string, nextTitle?: string) => {
      if (keyRef.current === key) stop();
      else speak(key, rawMarkdown, nextTitle);
    },
    [speak, stop],
  );

  const pause = useCallback(() => {
    const s = synth();
    if (!s || keyRef.current === null || pausedRef.current) return;
    const duration = estimateDurationSec(chunksRef.current, rateRef.current);
    elapsedRef.current = Math.min(
      offsetRef.current + (performance.now() - chunkStartRef.current) / 1000,
      duration,
    );
    setElapsedSec(elapsedRef.current);
    try {
      s.pause();
    } catch {
      /* noop */
    }
    pausedRef.current = true;
    setPaused(true);
  }, []);

  const resume = useCallback(() => {
    const s = synth();
    if (!s || keyRef.current === null || !pausedRef.current) return;
    offsetRef.current = elapsedRef.current;
    chunkStartRef.current = performance.now();
    pausedRef.current = false;
    setPaused(false);
    if (!s.speaking) {
      // The engine dropped the utterance while paused (or we cancelled it on a
      // rate/voice change): re-speak the current chunk from this position.
      playChunkRef.current(chunkIndexRef.current, genRef.current);
    } else {
      try {
        s.resume();
      } catch {
        /* noop */
      }
    }
  }, []);

  const togglePause = useCallback(() => {
    if (pausedRef.current) resume();
    else pause();
  }, [pause, resume]);

  const seekBy = useCallback((deltaSec: number) => {
    const s = synth();
    if (!s || keyRef.current === null) return;
    const chunks = chunksRef.current;
    if (chunks.length === 0) return;
    const duration = estimateDurationSec(chunks, rateRef.current);
    const target = Math.min(Math.max(0, elapsedRef.current + deltaSec), duration);
    const index = chunkIndexForTime(chunks, target * rateRef.current);
    if (index < 0) return;
    const gen = ++genRef.current;
    try {
      s.cancel();
    } catch {
      /* noop */
    }
    elapsedRef.current = target;
    setElapsedSec(target);
    chunkIndexRef.current = index;
    offsetRef.current = target;
    chunkStartRef.current = performance.now();
    // While paused, stay paused at the new position; resume() re-speaks it.
    if (!pausedRef.current) playChunkRef.current(index, gen);
  }, []);

  const setRate = useCallback(
    (nextRate: number) => {
      const safeRate = Number.isFinite(nextRate) && nextRate > 0 ? nextRate : 1;
      rateRef.current = safeRate;
      setRateState(safeRate);
      setDurationSec(estimateDurationSec(chunksRef.current, safeRate));
      writeTtsPrefs({ ...prefsRef.current, defaultRate: safeRate });
      restartCurrentChunk();
    },
    [restartCurrentChunk],
  );

  // Live-sync rate & voice preference changes made anywhere (player popover,
  // providers settings page) into an in-flight reading.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onPrefsChanged = (e: Event) => {
      const detail = (e as CustomEvent<TtsPrefs | undefined>).detail;
      const next = detail && typeof detail === "object" ? detail : readTtsPrefs();
      let apply = false;
      if (next.defaultRate !== rateRef.current) {
        rateRef.current = next.defaultRate;
        setRateState(next.defaultRate);
        setDurationSec(estimateDurationSec(chunksRef.current, next.defaultRate));
        apply = true;
      }
      if ((next.voiceUri ?? null) !== voiceUriRef.current) {
        voiceUriRef.current = next.voiceUri ?? null;
        apply = true;
      }
      if (apply) restartCurrentChunk();
    };
    window.addEventListener(TTS_PREFS_CHANGED_EVENT, onPrefsChanged);
    return () => window.removeEventListener(TTS_PREFS_CHANGED_EVENT, onPrefsChanged);
  }, [restartCurrentChunk]);

  // Live timer: advances elapsedSec every 250ms while playing (frozen while
  // paused; also frozen if the engine itself reports a paused state).
  useEffect(() => {
    if (activeKey === null || paused || typeof window === "undefined") return;
    const id = window.setInterval(() => {
      const s = synth();
      if (!s || s.paused) return;
      const duration = estimateDurationSec(chunksRef.current, rateRef.current);
      const elapsed = Math.min(offsetRef.current + (performance.now() - chunkStartRef.current) / 1000, duration);
      elapsedRef.current = elapsed;
      setElapsedSec(elapsed);
    }, 250);
    return () => window.clearInterval(id);
  }, [activeKey, paused]);

  // Cancel speech cleanly on unmount.
  useEffect(
    () => () => {
      genRef.current += 1;
      try {
        synth()?.cancel();
      } catch {
        /* noop */
      }
    },
    [],
  );

  return {
    supported,
    activeKey,
    speaking: activeKey !== null,
    paused,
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
  };
}