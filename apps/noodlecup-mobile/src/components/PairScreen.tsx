import { useState } from "react";
import { QrCode, ClipboardPaste, ShieldCheck } from "lucide-react";
import { parsePairingLink } from "@noodlecup/relay-protocol";
import { Button, Textarea, EmptyState } from "./ui/primitives.js";
import { QrScannerSheet } from "./QrScannerSheet.js";
import { errorText } from "../lib/rpc.js";

export function PairScreen({ onPair, busy, revoked }: { onPair: (link: string) => Promise<void>; busy: boolean; revoked?: boolean }) {
  const [link, setLink] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [scanOpen, setScanOpen] = useState(false);

  const handleText = async (text: string) => {
    setScanOpen(false);
    setError(null);
    try {
      parsePairingLink(text); // validate before handing secrets to transport
      await onPair(text);
    } catch (e) { setError(errorText(e)); }
  };

  return (
    <div style={{ padding: 20, paddingTop: "calc(20px + env(safe-area-inset-top))", maxWidth: 520, margin: "0 auto" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <ShieldCheck size={26} aria-hidden />
        <h1 style={{ fontSize: 22, margin: 0 }}>Noodlecup Mobile</h1>
      </div>
      <p style={{ color: "var(--muted-foreground)", fontSize: 15 }}>
        Pair once with your host, then reconnect automatically over an encrypted relay — no VPN, no re-scan until revoked.
      </p>
      {revoked ? (
        <EmptyState title="Pairing revoked" body="This device was revoked by your host. Scan a fresh pairing QR to pair again." />
      ) : null}
      {error ? <p role="alert" style={{ color: "var(--destructive-text)", fontSize: 14 }}>{error}</p> : null}
      <Button variant="primary" style={{ width: "100%", marginTop: 10 }} disabled={busy} onClick={() => setScanOpen(true)}>
        <QrCode size={18} aria-hidden /> Scan pairing QR
      </Button>
      <div style={{ marginTop: 18 }}>
        <label htmlFor="pair-link" style={{ fontSize: 14, fontWeight: 600, display: "flex", gap: 6, alignItems: "center" }}>
          <ClipboardPaste size={16} aria-hidden /> Or paste pairing link
        </label>
        <Textarea id="pair-link" value={link} onChange={(e) => setLink(e.target.value)} placeholder="noodlecup-mobile://pair?relay=…#hostPub=…&pairCode=…&sas=…" />
        <p style={{ color: "var(--muted-foreground)", fontSize: 12 }}>
          Secret material stays in the link fragment and is never sent to the relay in cleartext.
        </p>
        <Button
          style={{ width: "100%", marginTop: 8 }} disabled={busy || !link.trim()}
          onClick={() => { void handleText(link.trim()); }}
        >
          {busy ? "Pairing…" : "Pair with pasted link"}
        </Button>
      </div>
      <QrScannerSheet open={scanOpen} onClose={() => setScanOpen(false)} onText={(t) => { void handleText(t); }} />
    </div>
  );
}
