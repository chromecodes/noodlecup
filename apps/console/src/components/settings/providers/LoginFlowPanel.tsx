import { useCallback, useEffect, useRef, useState } from "react";
import type { ProfileDiscovery } from "@noodlecup/domain";
import { Check, Link2 } from "lucide-react";
import { api, wsUrl } from "../../../api.js";
import { CopyButton } from "../../CopyButton.js";
import { Alert } from "../../ui/alert.js";
import { Button } from "../../ui/button.js";
import { Input } from "../../ui/input.js";

interface LoginLogEntry {
  type: string;
  text?: string;
  url?: string;
  code?: number;
}

export interface LoginFlowResult {
  profileId: string;
  loginId: string;
  exitCode: number;
  /** Result of the automatic post-exit discover (exit 0 only); null on failure or skip. */
  discovery: ProfileDiscovery | null;
  /** Honest error text when the post-exit discover itself failed. */
  error?: string;
}

/**
 * The ONE interactive sign-in implementation (blueprint §2.5, rule 4 —
 * extracted from `AddAccountWizard` step 4): WebSocket `login_subscribe`
 * (the server replays the buffered log synchronously), live `login_event`
 * rendering, URL lines with `CopyButton`, code/callback input via
 * `login_input`, and exit handling with an automatic post-exit discover.
 * Hosted by both the wizard and the resumable `SigninDialog`.
 *
 * Resumability (T3 V6): the socket is opened imperatively (never in a
 * mount effect), so unmounting the panel only closes the socket — the
 * server-side login keeps running. Reopening with `resume` shows
 * "Continue sign-in"; resubscribing replays the full buffered log.
 */
export function LoginFlowPanel({
  startLogin,
  resume = null,
  autoStart = false,
  supportsNoBrowser = false,
  onLoginStarted,
  onFinished,
}: {
  /** Start a fresh login (the wizard creates the profile first); returns the ids to stream. */
  startLogin: (noBrowser: boolean) => Promise<{ profileId: string; loginId: string }>;
  /** Existing login offered for resume — the user confirms with "Continue sign-in". */
  resume?: { profileId: string; loginId: string } | null;
  /** V6 "single method starts immediately": begin the login on mount (never when resuming). */
  autoStart?: boolean;
  supportsNoBrowser?: boolean;
  onLoginStarted?: (info: { profileId: string; loginId: string }) => void;
  onFinished?: (result: LoginFlowResult) => void;
}) {
  const [active, setActive] = useState<{ profileId: string; loginId: string } | null>(resume);
  const [subscribed, setSubscribed] = useState(false);
  const [wsOpen, setWsOpen] = useState(false);
  const [entries, setEntries] = useState<LoginLogEntry[]>([]);
  const [exitCode, setExitCode] = useState<number | null>(null);
  const [discoverError, setDiscoverError] = useState<string | null>(null);
  const [authCode, setAuthCode] = useState("");
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [noBrowser, setNoBrowser] = useState(true);
  const wsRef = useRef<WebSocket | null>(null);
  const finishedRef = useRef(false);
  const autoStartedRef = useRef(false);
  const onFinishedRef = useRef(onFinished);
  onFinishedRef.current = onFinished;

  // Unmount closes the socket only — the server-side login keeps running, so
  // a later resume can resubscribe and replay the buffered log (V6 pattern).
  useEffect(
    () => () => {
      try {
        wsRef.current?.close();
      } catch {
        /* noop */
      }
      wsRef.current = null;
    },
    [],
  );

  const subscribe = useCallback((info: { profileId: string; loginId: string }) => {
    try {
      wsRef.current?.close();
    } catch {
      /* noop */
    }
    finishedRef.current = false;
    setDiscoverError(null);
    setSubscribed(true);
    setWsOpen(false);
    const ws = new WebSocket(wsUrl());
    wsRef.current = ws;
    ws.onopen = () => {
      setWsOpen(true);
      try {
        ws.send(JSON.stringify({ type: "login_subscribe", loginId: info.loginId }));
      } catch {
        /* dropped */
      }
    };
    ws.onclose = () => {
      setWsOpen(false);
      if (wsRef.current === ws) wsRef.current = null;
    };
    ws.onerror = () => {
      /* the close event follows; the exit state owns honest errors */
    };
    ws.onmessage = (ev) => {
      try {
        const m = JSON.parse(String(ev.data)) as {
          type?: string;
          loginId?: string;
          event?: { type: string; text?: string; url?: string; code?: number };
        };
        if (m.type !== "login_event" || !m.event) return;
        if (m.loginId !== undefined && m.loginId !== info.loginId) return;
        const e = m.event;
        setEntries((cur) => [...cur, e]);
        if (e.type === "exit" && !finishedRef.current) {
          finishedRef.current = true;
          const code = typeof e.code === "number" ? e.code : -1;
          setExitCode(code);
          void (async () => {
            let discovery: ProfileDiscovery | null = null;
            let error: string | undefined;
            if (code === 0) {
              // Sign-in completed: discover immediately instead of racing the token write.
              try {
                discovery = await api.discover(info.profileId);
              } catch (err: unknown) {
                error = err instanceof Error ? err.message : String(err);
                setDiscoverError(error);
              }
            }
            onFinishedRef.current?.({
              profileId: info.profileId,
              loginId: info.loginId,
              exitCode: code,
              discovery,
              ...(error ? { error } : {}),
            });
          })();
        }
      } catch {
        /* ignore malformed frames */
      }
    };
  }, []);

  const handleStart = async () => {
    setStarting(true);
    setStartError(null);
    try {
      const info = await startLogin(noBrowser);
      setEntries([]);
      setExitCode(null);
      setDiscoverError(null);
      setAuthCode("");
      setActive(info);
      onLoginStarted?.(info);
      subscribe(info);
    } catch (e: unknown) {
      setStartError(e instanceof Error ? e.message : String(e));
    } finally {
      setStarting(false);
    }
  };
  const handleStartRef = useRef(handleStart);
  handleStartRef.current = handleStart;

  // Auto-start (V6 single-method): fires once per mount, never on resume.
  // StrictMode-safe via the ref guard; the WS itself stays imperative.
  useEffect(() => {
    if (!autoStart || resume || active || autoStartedRef.current) return;
    autoStartedRef.current = true;
    void handleStartRef.current();
  }, [autoStart, resume, active]);

  const handleContinue = () => {
    if (!active) return;
    setEntries([]);
    setExitCode(null);
    setDiscoverError(null);
    setAuthCode("");
    subscribe(active);
  };

  const handleStartOver = () => {
    try {
      wsRef.current?.close();
    } catch {
      /* noop */
    }
    wsRef.current = null;
    setActive(null);
    setSubscribed(false);
    setWsOpen(false);
    setEntries([]);
    setExitCode(null);
    setDiscoverError(null);
    setAuthCode("");
    setStartError(null);
  };

  const handleSubmitCode = () => {
    const text = authCode.trim();
    if (!text || !active || !wsRef.current) return;
    try {
      wsRef.current.send(JSON.stringify({ type: "login_input", loginId: active.loginId, text }));
    } catch {
      /* dropped */
    }
    setAuthCode("");
  };

  // --- Start UI (no active login) ---
  if (!active) {
    return (
      <div className="space-y-2">
        {supportsNoBrowser ? (
          <label className="flex cursor-pointer items-center gap-2 text-xs text-[var(--muted-foreground)]">
            <input type="checkbox" checked={noBrowser} onChange={(e) => setNoBrowser(e.target.checked)} />
            No-browser flow (paste the authorization code below)
          </label>
        ) : null}
        <Button variant="default" size="md" disabled={starting} onClick={() => void handleStart()}>
          {starting ? "Starting…" : "Start sign-in"}
        </Button>
        {startError ? <Alert variant="destructive">{startError}</Alert> : null}
      </div>
    );
  }

  // --- Resume UI (login running server-side, this panel not yet subscribed) ---
  if (!subscribed) {
    return (
      <div className="space-y-2">
        <p className="text-xs leading-relaxed text-[var(--muted-foreground)]">
          A sign-in is already running for this account. Closing this dialog leaves it running — continue here to watch its output.
        </p>
        <div className="flex gap-2">
          <Button variant="default" size="md" onClick={handleContinue}>
            Continue sign-in
          </Button>
          <Button variant="ghost" size="md" onClick={handleStartOver}>
            Start over
          </Button>
        </div>
      </div>
    );
  }

  // --- Live / exited UI ---
  const outputText = entries
    .filter((e) => e.type !== "url" && e.type !== "exit")
    .map((e) => (e.type === "output" ? e.text ?? "" : `[${e.type}]`))
    .join("");
  const urls = entries.filter((e) => e.type === "url" && e.url);

  return (
    <div className="space-y-2.5">
      <pre
        aria-label="Sign-in output"
        className="max-h-40 overflow-y-auto whitespace-pre-wrap rounded-md border border-[var(--border-hairline)] bg-[var(--surface-recessed)] p-2 font-mono text-xs text-[var(--muted-foreground)]"
      >
        {outputText || "Waiting for login output…"}
      </pre>
      {urls.map((u, i) => (
        <div
          key={i}
          className="flex items-center gap-1.5 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-raised)] px-2 py-1.5"
        >
          <Link2 className="h-3.5 w-3.5 shrink-0 text-[var(--subtle-foreground)]" aria-hidden="true" />
          <a
            href={u.url}
            target="_blank"
            rel="noreferrer"
            className="min-w-0 flex-1 truncate font-mono text-xs text-[var(--primary)] underline-offset-2 hover:underline"
          >
            {u.url}
          </a>
          <CopyButton text={u.url!} label="Copy sign-in URL" />
        </div>
      ))}
      {exitCode === null ? (
        <>
          <div className="flex gap-2">
            <Input
              className="min-w-0 flex-1"
              placeholder="Paste authorization code or full callback URL"
              aria-label="Authorization code or callback URL"
              value={authCode}
              onChange={(e) => setAuthCode(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleSubmitCode();
              }}
            />
            <Button variant="secondary" size="md" disabled={!authCode.trim() || !wsOpen} onClick={handleSubmitCode}>
              Submit code
            </Button>
          </div>
          <p className="text-xs leading-relaxed text-[var(--muted-foreground)]">
            Open the URL above, sign in with the account for this profile, then paste the authorization code (or full
            callback URL) here. Discovery runs automatically once the login command exits.
          </p>
        </>
      ) : exitCode !== 0 ? (
        <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--destructive-text)]">
          <span>Sign-in failed (login command exited with code {exitCode}). Check the output above and try again.</span>
          <Button variant="secondary" size="sm" onClick={handleStartOver}>
            Start over
          </Button>
        </div>
      ) : (
        <div className="space-y-1.5">
          <div className="flex items-center gap-1.5 text-xs text-[var(--success)]">
            <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>Sign-in completed — models and quota refreshed.</span>
          </div>
          {discoverError ? <Alert variant="destructive">Discover after sign-in failed: {discoverError}</Alert> : null}
        </div>
      )}
    </div>
  );
}