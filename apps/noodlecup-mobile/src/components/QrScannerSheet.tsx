import { useEffect, useRef, useState } from "react";
import jsQR from "jsqr";
import { Button, EmptyState } from "./ui/primitives.js";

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
 */
export function QrScannerSheet({ open, onClose, onText }: { open: boolean; onClose: () => void; onText: (text: string) => void }) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number>(0);
  const doneRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [usingJsqr, setUsingJsqr] = useState(false);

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
  return (
    <div style={{ position: "fixed", inset: 0, zIndex: 70, background: "var(--canvas)", display: "flex", flexDirection: "column", padding: 16, paddingTop: "calc(16px + env(safe-area-inset-top))" }} role="dialog" aria-modal="true" aria-label="Scan pairing QR">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <div style={{ fontSize: 18, fontWeight: 700 }}>Scan pairing QR</div>
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
      </div>
      {/* video stays mounted for the whole sheet lifetime (mount-race guard) */}
      <video ref={videoRef} playsInline muted style={{ width: "100%", maxHeight: "52dvh", borderRadius: 14, border: "1px solid var(--border-strong)", marginTop: 14, background: "var(--surface-recessed)" }} />
      <canvas ref={canvasRef} style={{ display: "none" }} />
      {error ? <EmptyState title="Camera unavailable" body={error} /> : null}
      <p style={{ color: "var(--muted-foreground)", fontSize: 13 }}>
        Point at the QR in desktop Settings → Mobile Connect ({usingJsqr ? "photo/JS decoder" : "native detector"}).
      </p>
      <label style={{ display: "block", marginTop: 8 }}>
        <span style={{ fontSize: 14, fontWeight: 600 }}>Or choose a QR photo</span>
        <input
          type="file" accept="image/*" capture="environment" style={{ display: "block", marginTop: 8 }}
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
      </label>
    </div>
  );
}
