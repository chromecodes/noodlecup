import { useMemo, useState } from "react";
import { THEME_CATEGORIES, THEME_DEFINITIONS, TTS_ENGINES, TTS_SPEEDS } from "@noodlecup/mobile-core";
import { Badge, Button, Card, ConfirmDialog, SheetSelect } from "../components/ui/primitives.js";
import { copyText, errorText, rpc } from "../lib/rpc.js";
import { formatRedactedDiagnostics } from "@noodlecup/mobile-core";
import type { MobilePrefs } from "../lib/prefs.js";
import type { RelayClient } from "../transport/relayClient.js";

function Toggle({ label, hint, value, onChange }: { label: string; hint?: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, padding: "10px 0", borderTop: "1px solid var(--border)" }}>
      <div>
        <div style={{ fontSize: 15, fontWeight: 600 }}>{label}</div>
        {hint ? <div style={{ fontSize: 12, color: "var(--muted-foreground)" }}>{hint}</div> : null}
      </div>
      <Button variant={value ? "primary" : "ghost"} aria-pressed={value} onClick={() => onChange(!value)}>{value ? "On" : "Off"}</Button>
    </div>
  );
}

export function SettingsView({ client, prefs, onPrefs, onUnpaired }: {
  client: RelayClient; prefs: MobilePrefs; onPrefs: (p: MobilePrefs) => void; onUnpaired: () => void;
}) {
  const [unpairOpen, setUnpairOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [voices, setVoices] = useState<string[]>([]);
  const [rtt, setRtt] = useState<number | null>(null);
  const diag = client.diagnostics();
  const cacheBytes = useMemo(() => {
    try {
      let total = 0;
      for (let i = 0; i < localStorage.length; i += 1) {
        const k = localStorage.key(i);
        if (k?.startsWith("noodlecup-mobile:")) total += (localStorage.getItem(k)?.length ?? 0) + k.length;
      }
      return total;
    } catch { return 0; }
  }, [diag.state]);

  const diagnosticsText = useMemo(() => formatRedactedDiagnostics({ ...diag, cacheBytes }), [diag, cacheBytes]);

  const set = (patch: Partial<MobilePrefs>) => onPrefs({ ...prefs, ...patch });

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <h2 style={{ margin: 0, fontSize: 20 }}>Settings</h2>
      {notice ? <p role="status" style={{ color: "var(--muted-foreground)", fontSize: 14 }}>{notice}</p> : null}

      <section aria-label="Connection and host">
        <h3 style={{ fontSize: 15, margin: "0 0 8px" }}>Connection &amp; host</h3>
        <Card>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <Badge tone={client.state === "connected" ? "success" : client.state === "revoked" ? "destructive" : "warning"}>{client.state}</Badge>
            <Badge tone="primary">E2EE Relay</Badge>
          </div>
          <div className="nc-code" style={{ marginTop: 10 }}>
            {`Relay: ${client.relayUrl ?? "—"}\nRoom: ${client.roomId ?? "—"}\nSAS safety code: ${client.sas ?? "—"}\nDevice: ${client.deviceId ?? "—"}`}
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10 }}>
            <Button variant="ghost" disabled={!client.relayUrl} onClick={() => void copyText(client.relayUrl ?? "").then(() => setNotice("Relay URL copied."))}>Copy relay URL</Button>
            <Button variant="ghost" onClick={() => void client.pingRtt().then((v) => { setRtt(v); setNotice(v === null ? "Test connection: no pong measured (RTT —)." : `Test connection: ${v} ms RTT.`); })}>Test connection</Button>
            <span style={{ fontSize: 13, color: "var(--muted-foreground)", alignSelf: "center" }}>RTT: {rtt === null ? "—" : `${rtt} ms`}</span>
          </div>
          <p style={{ fontSize: 12, color: "var(--muted-foreground)" }}>Relay URL is part of the pinned pairing and is read-only here — re-pair (QR) to change hosts.</p>
          <Button variant="destructive" onClick={() => setUnpairOpen(true)}>Unpair &amp; revoke</Button>
        </Card>
        <Card style={{ marginTop: 10, opacity: 0.7 }}>
          <strong>Hosts</strong>
          <p style={{ color: "var(--muted-foreground)", fontSize: 14 }}>0.2 multi-node — coming later. One pinned host per install in this release.</p>
          <Button disabled>Hosts (0.2 multi-node — coming later)</Button>
        </Card>
      </section>

      <section aria-label="Appearance">
        <h3 style={{ fontSize: 15, margin: "0 0 8px" }}>Appearance</h3>
        <Card style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <SheetSelect label="Theme" value={prefs.theme} options={THEME_DEFINITIONS.map((t) => ({ value: t.id, label: t.label, hint: `${THEME_CATEGORIES.find((c) => c.id === t.category)?.label ?? t.category} — ${t.description}` }))} onChange={(v) => set({ theme: v as MobilePrefs["theme"] })} />
          <SheetSelect label="Font scale" value={prefs.fontScale} options={[{ value: "standard", label: "Standard" }, { value: "large", label: "Large" }]} onChange={(v) => set({ fontScale: v as MobilePrefs["fontScale"] })} />
          <SheetSelect label="Density" value={prefs.density} options={[{ value: "comfortable", label: "Comfortable" }, { value: "compact", label: "Compact" }]} onChange={(v) => set({ density: v as MobilePrefs["density"] })} />
        </Card>
      </section>

      <section aria-label="Audio">
        <h3 style={{ fontSize: 15, margin: "0 0 8px" }}>Audio / TTS</h3>
        <Card style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <SheetSelect label="Engine" value={prefs.ttsEngine} options={TTS_ENGINES.map((e) => ({ value: e, label: e }))} onChange={(v) => set({ ttsEngine: v as MobilePrefs["ttsEngine"] })} />
          <SheetSelect label="Voice" value={prefs.ttsVoice} placeholder="Host default" options={voices.map((v) => ({ value: v, label: v }))} onChange={(v) => set({ ttsVoice: v || null })} />
          <SheetSelect label="Speed" value={String(prefs.ttsSpeed)} options={TTS_SPEEDS.map((s) => ({ value: String(s), label: `${s}×` }))} onChange={(v) => set({ ttsSpeed: Number(v) as MobilePrefs["ttsSpeed"] })} />
          <Button variant="ghost" onClick={() => void rpc<{ voices?: string[] }>(client, "GET", "/api/tts/status").then((r) => setVoices(r.voices ?? [])).catch((e) => setNotice(errorText(e)))}>Load host voices</Button>
          <Toggle label="Block TTS on cellular / low bandwidth" hint="Requires explicit tap on Wi-Fi for synthesis." value={prefs.blockTtsOnCellular} onChange={(v) => set({ blockTtsOnCellular: v })} />
        </Card>
      </section>

      <section aria-label="Alerts">
        <h3 style={{ fontSize: 15, margin: "0 0 8px" }}>Alerts &amp; behavior</h3>
        <Card>
          <Toggle label="Foreground sounds" value={prefs.foregroundSounds} onChange={(v) => set({ foregroundSounds: v })} />
          <Toggle label="Foreground haptics" value={prefs.foregroundHaptics} onChange={(v) => set({ foregroundHaptics: v })} />
          <Toggle label="Keep approval banner until acted on" value={prefs.approvalBannerPersist} onChange={(v) => set({ approvalBannerPersist: v })} />
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, padding: "10px 0", borderTop: "1px solid var(--border)" }}>
            <div>
              <div style={{ fontSize: 15, fontWeight: 600 }}>Background push notifications</div>
              <div style={{ fontSize: 12, color: "var(--muted-foreground)" }}>Deferred to Phase 4 (FCM/UnifiedPush wake-ping). Foreground alerts only in this release.</div>
            </div>
            <Button disabled>Coming in Phase 4</Button>
          </div>
        </Card>
      </section>

      <section aria-label="Diagnostics">
        <h3 style={{ fontSize: 15, margin: "0 0 8px" }}>Diagnostics &amp; security</h3>
        <Card>
          <div className="nc-code">{diagnosticsText.replace(/^.*$/gm, (l) => l)}</div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10 }}>
            <Button variant="ghost" onClick={() => void copyText(diagnosticsText).then(() => setNotice("Redacted diagnostics copied."))}>Copy redacted diagnostics</Button>
            <Button variant="ghost" onClick={() => {
              try {
                const keys: string[] = [];
                for (let i = 0; i < localStorage.length; i += 1) { const k = localStorage.key(i); if (k?.startsWith("noodlecup-mobile:")) keys.push(k); }
                for (const k of keys) localStorage.removeItem(k);
              } catch { /* ignore */ }
              client.outboundQueue.clear();
              setNotice("Local cache cleared (pairing identity in secure storage is kept).");
            }}>Clear cache</Button>
          </div>
          <p style={{ fontSize: 12, color: "var(--muted-foreground)" }}>Cache size: {cacheBytes} bytes. Reports never contain tokens, keys, or pairing secrets.</p>
        </Card>
      </section>

      <ConfirmDialog open={unpairOpen} title="Unpair & revoke this device?" body="Sends a signed revoke to the host, deletes this device's identity keys, and returns to the pairing screen. The host will reject this device until re-paired." confirmLabel="Unpair & revoke" destructive
        onConfirm={() => { setUnpairOpen(false); void client.unpairAndRevoke().then(onUnpaired).catch((e) => setNotice(errorText(e))); }}
        onCancel={() => setUnpairOpen(false)} />
    </div>
  );
}
