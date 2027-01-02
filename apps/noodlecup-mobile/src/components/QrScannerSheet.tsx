import { useEffect, useRef, useState } from "react";
import jsQR from "jsqr";
import { Image as ImageIcon, X } from "lucide-react";
import { Button, EmptyState, IconButton } from "./ui/primitives.js";
import { registerBackHandler } from "../lib/backNavigation.js";

interface BarcodeDetectorLike { detect(source: CanvasImageSource): Promise<Array<{ rawValue?: string }>> }

function createNativeDetector(): BarcodeDetectorLike | null {
  const ctor = (globalThis as unknown as { BarcodeDetector?: new (o?: { formats?: string[] }) => BarcodeDetectorLike }).BarcodeDetector;
  if (typeof ctor !== "function") return null;
  try { return new ctor({ formats: ["qr_code"] }); } catch { return null; }
}

/**
 * In-app QR scanner sheet. The <video> element is mounted immediately on
 * first render (before getUserMedia resolves) to avoid the mount race the
 * console scanner hit. Detection: native BarcodeDetector when available,
 * else jsQR on canvas frames; photo-file fallback via capture input.
 * (Detection/cleanup logic is intentionally untouched by the UI rework.)
 */
export function QrScannerSheet({ open, onClose, onText }: { open: boolean; onClose: () => void; onText: (text: string) => void }) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number>(0);
  const doneRef = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const [error, setError] = useState<string | null>(null);
  const [usingJsqr, setUsingJsqr] = useState(false);

  useEffect(() => {
    if (!open) return;
    return registerBackHandler(() => {
      onCloseRef.current();
      return true;
    });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    doneRef.current = false;
    setError(null);
    let cancelled = false;
    const detector = createNativeDetector();
    setUsingJsqr(!detector);

    let jsqrMode = !detector;
    const tick = async (): Promise<void> => {
      if (cancelled || doneRef.current) return;
      const video = videoRef.current;
      if (video && video.readyState >= 2 && video.videoWidth > 0) {
        if (detector) {
          try {
            const codes = await detector.detect(video);
            const raw = codes[0]?.rawValue;
            if (raw) { doneRef.current = true; onText(raw); return; }
          } catch { jsqrMode = true; setUsingJsqr(true); }
        }
        if (jsqrMode) {
          const canvas = canvasRef.current;
          if (canvas && video) {
            canvas.width = video.videoWidth; canvas.height = video.videoHeight;
            const ctx = canvas.getContext("2d", { willReadFrequently: true });
            if (ctx) {
              ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
              const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
              const result = jsQR(img.data, img.width, img.height, { inversionAttempts: "attemptBoth" });
              if (result?.data) { doneRef.current = true; onText(result.data); return; }
            }
          }
        }
        rafRef.current = requestAnimationFrame(() => { void tick(); });
      } else {
        rafRef.current = requestAnimationFrame(() => { void tick(); });
      }
    };
    (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) { setError("Camera API is not available in this WebView. Use the photo or paste fallback below."); return; }
        const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
        if (cancelled) { stream.getTracks().forEach((t) => t.stop()); return; }
        streamRef.current = stream;
        if (videoRef.current) { videoRef.current.srcObject = stream; await videoRef.current.play().catch(() => undefined); }
        void tick();
      } catch {
        if (!cancelled) setError("Camera permission was denied or unavailable. Use the photo or paste fallback below.");
      }
    })();

    return () => {
      cancelled = true;
      cancelAnimationFrame(rafRef.current);
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open) return null;

  const corner = (pos: React.CSSProperties): React.CSSProperties => ({
    position: "absolute", width: 30, height: 30, borderColor: "var(--primary)", borderStyle: "solid", borderWidth: 0, ...pos,
  });

  return (
    <div
      className="nc-scrim-in"
      style={{
        position: "fixed", inset: 0, zIndex: 70, background: "var(--canvas)", display: "flex", flexDirection: "column",
        padding: 16, paddingTop: "calc(14px + env(safe-area-inset-top))", paddingBottom: "calc(16px + env(safe-area-inset-bottom))",
      }}
      role="dialog"
      aria-modal="true"
      aria-label="Scan pairing QR"
    >
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <div style={{ fontSize: 17, fontWeight: 700 }}>Scan pairing QR</div>
        <IconButton label="Close scanner" onClick={onClose}><X size={20} aria-hidden /></IconButton>
      </div>

      {/* video stays mounted for the whole sheet lifetime (mount-race guard) */}
      <div
        style={{
          position: "relative", width: "min(100%, 340px)", aspectRatio: "1 / 1", margin: "18px auto",
          borderRadius: 20, overflow: "hidden", background: "var(--surface-recessed)", border: "1px solid var(--border-strong)",
        }}
      >
        <video ref={videoRef} playsInline muted style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover" }} />
        <canvas ref={canvasRef} style={{ display: "none" }} />
        {/* viewfinder reticle */}
        <span aria-hidden style={corner({ top: 12, left: 12, borderTopWidth: 2.5, borderLeftWidth: 2.5, borderTopLeftRadius: 10 })} />
        <span aria-hidden style={corner({ top: 12, right: 12, borderTopWidth: 2.5, borderRightWidth: 2.5, borderTopRightRadius: 10 })} />
        <span aria-hidden style={corner({ bottom: 12, left: 12, borderBottomWidth: 2.5, borderLeftWidth: 2.5, borderBottomLeftRadius: 10 })} />
        <span aria-hidden style={corner({ bottom: 12, right: 12, borderBottomWidth: 2.5, borderRightWidth: 2.5, borderBottomRightRadius: 10 })} />
        {!error ? <span aria-hidden className="nc-scanline" /> : null}
      </div>

      {error ? (
        <EmptyState title="Camera unavailable" body={error} />
      ) : (
        <p style={{ color: "var(--muted-foreground)", fontSize: 13, textAlign: "center", margin: "2px 8px" }}>
          Point at the QR in desktop Settings → Mobile Connect ({usingJsqr ? "photo/JS decoder" : "native detector"}).
        </p>
      )}

      <div style={{ flex: 1 }} />

      <label style={{ display: "block" }}>
        <input
          type="file" accept="image/*" capture="environment"
          style={{ position: "absolute", width: 1, height: 1, opacity: 0, overflow: "hidden" }}
          onChange={async (e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            try {
              const bitmap = await createImageBitmap(file);
              const canvas = canvasRef.current ?? document.createElement("canvas");
              canvas.width = bitmap.width; canvas.height = bitmap.height;
              const ctx = canvas.getContext("2d", { willReadFrequently: true });
              if (!ctx) { setError("Could not read that photo."); return; }
              ctx.drawImage(bitmap, 0, 0);
              const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
              const result = jsQR(img.data, img.width, img.height, { inversionAttempts: "attemptBoth" });
              if (result?.data) onText(result.data); else setError("No QR code found in that photo. Try again or paste the link.");
            } catch { setError("Could not read that photo. Try again or paste the link."); }
          }}
        />
        <span
          className="nc-touch nc-press"
          style={{
            width: "100%", display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 8,
            borderRadius: 12, padding: "12px 16px", fontSize: 15, fontWeight: 600, cursor: "pointer",
            background: "var(--surface-raised)", color: "var(--foreground)", border: "1px solid var(--border-strong)",
          }}
        >
          <ImageIcon size={17} aria-hidden /> Or choose a QR photo
        </span>
      </label>
      <Button variant="ghost" style={{ width: "100%", marginTop: 8 }} onClick={onClose}>Cancel</Button>
    </div>
  );
}
