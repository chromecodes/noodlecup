import { useMemo, useState } from "react";
import {
  Activity, BellRing, ChevronDown, Copy, Gauge, LogOut, Radio, Trash2, Volume2, Wifi,
} from "lucide-react";
import { THEME_CATEGORIES, THEME_DEFINITIONS, TTS_ENGINES, TTS_SPEEDS, formatRedactedDiagnostics } from "@noodlecup/mobile-core";
import { Badge, BottomSheet, Button, Card, ConfirmDialog, IconButton, ListRow, SectionLabel, SegmentedControl, SheetSelect, StatusDot, ToggleRow, type BadgeTone } from "../components/ui/primitives.js";
import { copyText, errorText, rpc } from "../lib/rpc.js";
import { formatBytes, relayHostLabel } from "../lib/format.js";
import { parseQuotaRefreshHours, quotaRefreshOptions, type MobilePrefs } from "../lib/prefs.js";
import type { RelayClient } from "../transport/relayClient.js";

function stateTone(state: string): BadgeTone {
  if (state === "connected") return "success";
  if (state === "revoked" || state === "error") return "destructive";
  return "warning";
}

/** Collapsible mono pre-block (diagnostics). */
function ExpandableCode({ title, icon, text, children }: { title: string; icon: React.ReactNode; text: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <Card style={{ padding: 0, overflow: "hidden" }}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="nc-press"
        style={{ display: "flex", alignItems: "center", gap: 12, width: "100%", minHeight: 52, padding: "12px 14px", background: "none", border: "none", color: "var(--foreground)", textAlign: "left", cursor: "pointer" }}
      >
        <span style={{ color: "var(--subtle-foreground)", display: "inline-flex" }}>{icon}</span>
        <span style={{ flex: 1, fontSize: 15, fontWeight: 600 }}>{title}</span>
        <ChevronDown size={17} aria-hidden style={{ color: "var(--muted-foreground)", transform: open ? "none" : "rotate(-90deg)", transition: "transform 140ms ease-out" }} />
      </button>
      {open ? (
        <div style={{ padding: "0 14px 14px" }}>
          <div className="nc-code" style={{ background: "var(--surface-recessed)", border: "1px solid var(--border-hairline)", borderRadius: 10, padding: "10px 12px" }}>{text}</div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10 }}>{children}</div>
        </div>
      ) : null}
    </Card>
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
      <h2 style={{ margin: 0, fontSize: 20, letterSpacing: "-0.01em" }}>Settings</h2>
      {notice ? <p role="status" style={{ color: "var(--muted-foreground)", fontSize: 14, margin: 0 }}>{notice}</p> : null}

      <section aria-label="Connection and host">
        <SectionLabel>Connection &amp; E2EE</SectionLabel>
        <Card style={{ padding: "4px 14px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 9, padding: "12px 2px" }}>
            <StatusDot tone={stateTone(client.state)} pulse={client.state === "connected"} />
            <span style={{ flex: 1, fontSize: 15, fontWeight: 600 }}>{client.state}</span>
            <Badge tone="primary">E2EE relay</Badge>
          </div>
          <ListRow
            title="Relay" subtitle={<span className="nc-code" style={{ fontSize: 12 }}>{client.relayUrl ?? "—"}</span>}
            leading={<Wifi size={17} aria-hidden style={{ color: "var(--subtle-foreground)" }} />}
            trailing={
              <IconButton label="Copy relay URL" size={38} disabled={!client.relayUrl}
                style={{ background: "var(--surface-recessed)", border: "1px solid var(--border-hairline)", borderRadius: 10 }}
                onClick={() => void copyText(client.relayUrl ?? "").then(() => setNotice("Relay URL copied."))}>
                <Copy size={14} aria-hidden />
              </IconButton>
            }
          />
          <ListRow
            title={<>SAS safety code <span className="tnum nc-code" style={{ fontSize: 13, color: "var(--primary)" }}>{client.sas ?? "—"}</span></>}
            subtitle="Compare with your host screen before trusting the tunnel."
            leading={<Radio size={17} aria-hidden style={{ color: "var(--subtle-foreground)" }} />}
          />
          <ListRow
            title={<>Device ID <span className="tnum nc-code" style={{ fontSize: 12.5, color: "var(--muted-foreground)" }}>{client.deviceId ? `${client.deviceId.slice(0, 10)}…` : "—"}</span></>}
            leading={<Gauge size={17} aria-hidden style={{ color: "var(--subtle-foreground)" }} />}
            trailing={
              <IconButton label="Copy device ID" size={38} disabled={!client.deviceId}
                style={{ background: "var(--surface-recessed)", border: "1px solid var(--border-hairline)", borderRadius: 10 }}
                onClick={() => void copyText(client.deviceId ?? "").then(() => setNotice("Device ID copied."))}>
                <Copy size={14} aria-hidden />
              </IconButton>
            }
          />
          <ListRow
            title={<>Test connection <span className="tnum" style={{ color: rtt === null ? "var(--muted-foreground)" : "var(--success-text)", fontWeight: 700 }}>{rtt === null ? "" : `${rtt} ms`}</span></>}
            subtitle="Round-trip ping through the encrypted tunnel."
            leading={<Activity size={17} aria-hidden style={{ color: "var(--subtle-foreground)" }} />}
            trailing={
              <Button variant="ghost" style={{ minHeight: 40, padding: "8px 12px", fontSize: 13.5 }}
                onClick={() => void client.pingRtt().then((v) => { setRtt(v); setNotice(v === null ? "Test connection: no pong measured (RTT —)." : `Test connection: ${v} ms RTT.`); })}>
                Ping
              </Button>
            }
          />
          <ListRow
            title="Unpair & revoke"
            leading={<LogOut size={17} aria-hidden style={{ color: "var(--destructive-text)" }} />}
            onClick={() => setUnpairOpen(true)}
            trailing={<span style={{ fontSize: 13, color: "var(--destructive-text)", fontWeight: 600 }}>Revoke…</span>}
          />
        </Card>
        <p style={{ fontSize: 12, color: "var(--subtle-foreground)", margin: "8px 4px 0", lineHeight: 1.45 }}>
          The relay URL is part of the pinned pairing and is read-only here — re-pair (QR) to change hosts.
        </p>
        <Card style={{ marginTop: 10, opacity: 0.7 }}>
          <strong>Hosts</strong>
          <p style={{ color: "var(--muted-foreground)", fontSize: 14, margin: "6px 0 10px" }}>0.2 multi-node — coming later. One pinned host per install in this release.</p>
          <Button disabled>Hosts (0.2 multi-node — coming later)</Button>
        </Card>
      </section>

      <section aria-label="Appearance">
        <SectionLabel>Appearance</SectionLabel>
        <Card style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <SheetSelect label="Theme" value={prefs.theme} options={THEME_DEFINITIONS.map((t) => ({ value: t.id, label: t.label, hint: `${THEME_CATEGORIES.find((c) => c.id === t.category)?.label ?? t.category} — ${t.description}` }))} onChange={(v) => set({ theme: v as MobilePrefs["theme"] })} />
          <div>
            <div style={{ fontSize: 12, color: "var(--muted-foreground)", margin: "2px 2px 6px" }}>Font scale</div>
            <SegmentedControl ariaLabel="Font scale" value={prefs.fontScale} onChange={(v) => set({ fontScale: v })} options={[{ value: "standard", label: "Standard" }, { value: "large", label: "Large" }]} />
          </div>
          <div>
            <div style={{ fontSize: 12, color: "var(--muted-foreground)", margin: "2px 2px 6px" }}>Density</div>
            <SegmentedControl ariaLabel="Density" value={prefs.density} onChange={(v) => set({ density: v })} options={[{ value: "comfortable", label: "Comfortable" }, { value: "compact", label: "Compact" }]} />
          </div>
        </Card>
      </section>

      <section aria-label="Audio">
        <SectionLabel>Audio / TTS</SectionLabel>
        <Card style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <SheetSelect label="Engine" value={prefs.ttsEngine} options={TTS_ENGINES.map((e) => ({ value: e, label: e }))} onChange={(v) => set({ ttsEngine: v as MobilePrefs["ttsEngine"] })} />
          <SheetSelect label="Voice" value={prefs.ttsVoice} placeholder="Host default" options={voices.map((v) => ({ value: v, label: v }))} onChange={(v) => set({ ttsVoice: v || null })} />
          <SheetSelect label="Speed" value={String(prefs.ttsSpeed)} options={TTS_SPEEDS.map((s) => ({ value: String(s), label: `${s}×` }))} onChange={(v) => set({ ttsSpeed: Number(v) as MobilePrefs["ttsSpeed"] })} />
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <Volume2 size={16} aria-hidden style={{ color: "var(--subtle-foreground)" }} />
            <Button variant="ghost" style={{ minHeight: 40, padding: "8px 12px", fontSize: 13.5 }}
              onClick={() => void rpc<{ voices?: string[] }>(client, "GET", "/api/tts/status").then((r) => setVoices(r.voices ?? [])).catch((e) => setNotice(errorText(e)))}>
              Load host voices
            </Button>
            <span className="tnum" style={{ fontSize: 12.5, color: "var(--muted-foreground)" }}>{voices.length > 0 ? `${voices.length} loaded` : ""}</span>
          </div>
          <ToggleRow borderTop={false} label="Block TTS on cellular / low bandwidth" hint="Requires explicit tap on Wi-Fi for synthesis." checked={prefs.blockTtsOnCellular} onChange={(v) => set({ blockTtsOnCellular: v })} />
        </Card>
      </section>

      <section aria-label="Alerts">
        <SectionLabel>Alerts &amp; behavior</SectionLabel>
        <Card style={{ padding: "2px 14px" }}>
          <ToggleRow borderTop={false} label="Foreground sounds" checked={prefs.foregroundSounds} onChange={(v) => set({ foregroundSounds: v })} />
          <ToggleRow label="Foreground haptics" checked={prefs.foregroundHaptics} onChange={(v) => set({ foregroundHaptics: v })} />
          <ToggleRow label="Keep approval banner until acted on" checked={prefs.approvalBannerPersist} onChange={(v) => set({ approvalBannerPersist: v })} />
          {/* Decision 7: refresh timeframe pref, in sync with the Overview tile (same quotaRefreshOptions) */}
          <div style={{ padding: "12px 2px", borderTop: "1px solid var(--border-hairline)" }}>
            <div style={{ fontSize: 15, fontWeight: 600 }}>Quota refresh timeframe</div>
            <div style={{ fontSize: 12, color: "var(--muted-foreground)", marginTop: 2, lineHeight: 1.4, marginBottom: 8 }}>
              Display window for the Overview refresh estimate. Auto follows real provider reset timestamps — never a fabricated window.
            </div>
            <SheetSelect
              label="Timeframe"
              value={prefs.quotaRefreshHours === null ? "" : String(prefs.quotaRefreshHours)}
              options={quotaRefreshOptions()}
              onChange={(v) => set({ quotaRefreshHours: parseQuotaRefreshHours(v) })}
            />
          </div>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, padding: "12px 2px", borderTop: "1px solid var(--border-hairline)", opacity: 0.6 }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 15, fontWeight: 600 }}>Background push notifications</div>
              <div style={{ fontSize: 12, color: "var(--muted-foreground)", marginTop: 2, lineHeight: 1.4 }}>Deferred to Phase 4 (FCM/UnifiedPush wake-ping). Foreground alerts only in this release.</div>
            </div>
            <Button disabled style={{ flexShrink: 0 }}>Coming in Phase 4</Button>
          </div>
        </Card>
      </section>

      <section aria-label="Diagnostics">
        <SectionLabel>Diagnostics &amp; security</SectionLabel>
        <ExpandableCode
          title="Redacted diagnostics"
          icon={<BellRing size={17} aria-hidden />}
          text={diagnosticsText}
        >
          <Button variant="ghost" style={{ minHeight: 40, padding: "8px 12px", fontSize: 13.5 }}
            onClick={() => void copyText(diagnosticsText).then(() => setNotice("Redacted diagnostics copied."))}>
            <Copy size={14} aria-hidden /> Copy
          </Button>
          <Button variant="ghost" style={{ minHeight: 40, padding: "8px 12px", fontSize: 13.5 }}
            onClick={() => {
              try {
                const keys: string[] = [];
                for (let i = 0; i < localStorage.length; i += 1) { const k = localStorage.key(i); if (k?.startsWith("noodlecup-mobile:")) keys.push(k); }
                for (const k of keys) localStorage.removeItem(k);
              } catch { /* ignore */ }
              client.outboundQueue.clear();
              setNotice("Local cache cleared (pairing identity in secure storage is kept).");
            }}>
            <Trash2 size={14} aria-hidden /> Clear cache
          </Button>
        </ExpandableCode>
        <p className="tnum" style={{ fontSize: 12, color: "var(--subtle-foreground)", margin: "8px 4px 0", lineHeight: 1.45 }}>
          Cache size: {formatBytes(cacheBytes)} ({cacheBytes} bytes). Reports never contain tokens, keys, or pairing secrets.
        </p>
      </section>

      <ConfirmDialog open={unpairOpen} title="Unpair & revoke this device?" body="Sends a signed revoke to the host, deletes this device's identity keys, and returns to the pairing screen. The host will reject this device until re-paired." confirmLabel="Unpair & revoke" destructive
        onConfirm={() => { setUnpairOpen(false); void client.unpairAndRevoke().then(onUnpaired).catch((e) => setNotice(errorText(e))); }}
        onCancel={() => setUnpairOpen(false)} />
    </div>
  );
}
