import { useState } from "react";
import { QrCode, ClipboardPaste, ShieldCheck } from "lucide-react";
import { parsePairingLink } from "@noodlecup/relay-protocol";
import { BottomSheet, Button, Textarea } from "./ui/primitives.js";
import { QrScannerSheet } from "./QrScannerSheet.js";
import { errorText } from "../lib/rpc.js";

export function PairScreen({ onPair, busy, revoked, error }: { onPair: (link: string) => Promise<void>; busy: boolean; revoked?: boolean; error?: string | null }) {
  const [link, setLink] = useState("");
  const [localError, setError] = useState<string | null>(null);
  const [scanOpen, setScanOpen] = useState(false);
  const [pasteOpen, setPasteOpen] = useState(false);

  const handleText = async (text: string) => {
    setScanOpen(false);
    setPasteOpen(false);
    setError(null);
    try {
      parsePairingLink(text); // validate before handing secrets to transport
      await onPair(text);
    } catch (e) { setError(errorText(e)); }
  };

  const shownError = localError ?? error ?? null;

  return (
    <div
      style={{
        minHeight: "100dvh", display: "flex", flexDirection: "column", padding: 24,
        paddingTop: "calc(24px + env(safe-area-inset-top))", paddingBottom: "calc(24px + env(safe-area-inset-bottom))",
        maxWidth: 520, margin: "0 auto",
      }}
    >
      <div style={{ marginTop: "9dvh", textAlign: "center" }}>
        <div
          aria-hidden
          style={{
            width: 68, height: 68, margin: "0 auto", borderRadius: 22, display: "flex", alignItems: "center", justifyContent: "center",
            background: "var(--surface-selected)", border: "1px solid var(--surface-selected-border)", color: "var(--primary)",
          }}
        >
          <ShieldCheck size={32} aria-hidden />
        </div>
        <h1 style={{ fontSize: 24, margin: "16px 0 0", letterSpacing: "-0.01em" }}>Noodlecup Mobile</h1>
        <p style={{ color: "var(--muted-foreground)", fontSize: 15, lineHeight: 1.5, margin: "10px auto 0", maxWidth: 360 }}>
          Pair once with your host, then reconnect automatically over an encrypted relay — no VPN, no re-scan until revoked.
        </p>
      </div>

      <div style={{ flex: 1 }} />

      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        {revoked ? (
          <div role="status" style={{ borderRadius: 14, background: "var(--surface-warning)", border: "1px solid var(--surface-warning-border)", color: "var(--warning-text)", padding: "12px 14px", fontSize: 14, lineHeight: 1.45 }}>
            <strong>Pairing revoked.</strong> This device was revoked by your host. Scan a fresh pairing QR to pair again.
          </div>
        ) : null}
        {shownError ? (
          <p role="alert" style={{ color: "var(--destructive-text)", fontSize: 14, margin: 0, textAlign: "center", lineHeight: 1.45 }}>{shownError}</p>
        ) : null}
        <Button variant="primary" style={{ width: "100%", minHeight: 52, fontSize: 16 }} disabled={busy} onClick={() => setScanOpen(true)}>
          <QrCode size={19} aria-hidden /> {busy ? "Pairing…" : "Scan pairing QR"}
        </Button>
        <Button variant="secondary" style={{ width: "100%" }} disabled={busy} onClick={() => setPasteOpen(true)}>
          <ClipboardPaste size={17} aria-hidden /> Paste pairing link
        </Button>
        <p style={{ color: "var(--subtle-foreground)", fontSize: 12, textAlign: "center", margin: "6px 0 0", lineHeight: 1.45 }}>
          Secret material stays in the link fragment and is never sent to the relay in cleartext.
        </p>
      </div>

      <QrScannerSheet open={scanOpen} onClose={() => setScanOpen(false)} onText={(t) => { void handleText(t); }} />

      {pasteOpen ? (
        <BottomSheet title="Paste pairing link" onClose={() => setPasteOpen(false)}>
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <Textarea
              id="pair-link"
              value={link}
              onChange={(e) => setLink(e.target.value)}
              placeholder="noodlecup-mobile://pair?relay=…#hostPub=…&pairCode=…&sas=…"
              aria-label="Pairing link"
              autoFocus
            />
            <Button
              variant="primary" style={{ width: "100%", minHeight: 48 }}
              disabled={busy || !link.trim()}
              onClick={() => { void handleText(link.trim()); }}
            >
              {busy ? "Pairing…" : "Pair with pasted link"}
            </Button>
            <p style={{ color: "var(--muted-foreground)", fontSize: 12, margin: 0, lineHeight: 1.45 }}>
              The link is validated on this device before anything is handed to the transport.
            </p>
          </div>
        </BottomSheet>
      ) : null}
    </div>
  );
}
