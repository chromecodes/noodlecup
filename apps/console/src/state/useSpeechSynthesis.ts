import { useCallback, useEffect, useRef, useState } from "react";
import { speechText } from "../lib/speechText.js";

export interface SpeechSynthesisState {
  supported: boolean;
  activeKey: string | null;
  speaking: boolean;
  speak: (key: string, rawMarkdown: string) => void;
  stop: () => void;
  toggle: (key: string, rawMarkdown: string) => void;
}

/** Web Speech Synthesis hook: one message at a time, play/stop toggle. */
export function useSpeechSynthesis(): SpeechSynthesisState {
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const supported = typeof window !== "undefined" && "speechSynthesis" in window;
  const keyRef = useRef<string | null>(null);
  keyRef.current = activeKey;

  const stop = useCallback(() => {
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      try { window.speechSynthesis.cancel(); } catch { /* noop */ }
    }
    setActiveKey(null);
  }, []);

  const speak = useCallback((key: string, rawMarkdown: string) => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    const text = speechText(rawMarkdown);
    if (!text) return;
    try { window.speechSynthesis.cancel(); } catch { /* noop */ }
    const utter = new SpeechSynthesisUtterance(text);
    utter.onend = () => setActiveKey((cur) => (cur === key ? null : cur));
    utter.onerror = () => setActiveKey((cur) => (cur === key ? null : cur));
    setActiveKey(key);
    try { window.speechSynthesis.speak(utter); } catch { setActiveKey(null); }
  }, []);

  const toggle = useCallback((key: string, rawMarkdown: string) => {
    if (keyRef.current === key) stop();
    else speak(key, rawMarkdown);
  }, [speak, stop]);

  useEffect(() => () => {
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      try { window.speechSynthesis.cancel(); } catch { /* noop */ }
    }
  }, []);

  return { supported, activeKey, speaking: activeKey !== null, speak, stop, toggle };
}
