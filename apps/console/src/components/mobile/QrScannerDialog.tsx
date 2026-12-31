import { useEffect, useRef, useState } from "react";
import { AlertTriangle, CameraOff, ScanLine } from "lucide-react";
import {
  createNativeQrDetector,
  decodeImageDataQr,
  resolveScannedPairingPayload,
  type NativeQrDetector,
  type ScannedPairingPayloadSuccess,
} from "../../lib/qrScanner.js";
import { Alert } from "../ui/alert.js";
import { Button } from "../ui/button.js";
import { Dialog, DialogContent } from "../ui/dialog.js";

const SCAN_INTERVAL_MS = 130;
const MAX_SCAN_DIMENSION = 512;
const MAX_PHOTO_DIMENSION = 1600;

type ScannerPhase = "starting" | "scanning" | "unavailable";

export interface QrScannerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called once with a valid, resolved pairing payload. The parent closes the dialog. */
  onDetected: (payload: ScannedPairingPayloadSuccess) => void;
  /** True on web/PWA (current origin is the server); false inside the native APK. */
  allowCodeOnly: boolean;
}

function mapCameraError(err: unknown): string {
  const name = err instanceof DOMException ? err.name : "";
  switch (name) {
    case "NotAllowedError":
    case "PermissionDeniedError":
    case "SecurityError":
      return "Camera permission was denied. Allow camera access for Noodlecup in your browser or app settings, or use the photo option below.";
    case "NotFoundError":
    case "DevicesNotFoundError":
    case "OverconstrainedError":
      return "No usable camera was found on this device. Use the photo option below instead.";
    case "NotReadableError":
    case "TrackStartError":
      return "The camera is already in use by another app. Close it and try again, or use the photo option below.";
    default:
      return "The camera could not be started. Use the photo option below instead.";
  }
}

function cameraAvailabilityBlocker(): string | null {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
    return "This browser does not support in-app camera access. Use the photo option below instead.";
  }
  if (typeof window !== "undefined" && !window.isSecureContext) {
    return "Camera access requires a secure (HTTPS) connection. Open Noodlecup over HTTPS, or use the photo option below.";
  }
  return null;
}

/**
 * In-app pairing QR scanner dialog.
 *
 * Live camera mode (rear camera, ~130 ms throttled decode loop: native
 * `BarcodeDetector` when available, lazy `jsqr` otherwise) with a photo
 * fallback (`<input type="file" capture>`) when the camera is denied,
 * unavailable, or the context is insecure. Guaranteed teardown: every
 * `MediaStream` track and timer is stopped on success, close, Escape, or
 * unmount — the camera is never left active in the background.
 *
 * Never prompts for the camera on mount: the stream only starts while `open`
 * is true (user gesture), so Electron / desktop web is unaffected.
 */
export function QrScannerDialog({
  open,
  onOpenChange,
  onDetected,
  allowCodeOnly,
}: QrScannerDialogProps) {
  const [phase, setPhase] = useState<ScannerPhase>("starting");
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [photoBusy, setPhotoBusy] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const generationRef = useRef(0);
  const nativeDetectorRef = useRef<NativeQrDetector | null>(null);
  const lastRejectedRef = useRef<string | null>(null);
  const onDetectedRef = useRef(onDetected);

  useEffect(() => {
    onDetectedRef.current = onDetected;
  });

  useEffect(() => {
    if (!open) return;

    const generation = ++generationRef.current;
    let cancelled = false;
    setPhase("starting");
    setCameraError(null);
    setScanError(null);
    setPhotoError(null);
    setPhotoBusy(false);
    lastRejectedRef.current = null;
    nativeDetectorRef.current = createNativeQrDetector();

    const isStale = () => cancelled || generation !== generationRef.current;

    const stopAll = () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      const stream = streamRef.current;
      streamRef.current = null;
      if (stream) {
        for (const track of stream.getTracks()) {
          track.stop();
        }
      }
      const video = videoRef.current;
      if (video) {
        video.srcObject = null;
      }
    };

    const scheduleNext = (delayMs: number) => {
      if (isStale()) return;
      timerRef.current = setTimeout(() => {
        void tick();
      }, delayMs);
    };

    const handleText = (text: string | null) => {
      if (!text || isStale()) return;
      const payload = resolveScannedPairingPayload(text, { allowCodeOnly });
      if (!payload.ok) {
        // Surface the honest reason once per distinct bad QR; keep scanning.
        if (lastRejectedRef.current !== text) {
          lastRejectedRef.current = text;
          setScanError(payload.error);
        }
        return;
      }
      stopAll();
      onDetectedRef.current(payload);
    };

    const tick = async () => {
      if (isStale()) return;
      if (typeof document !== "undefined" && document.hidden) {
        scheduleNext(500);
        return;
      }
      const video = videoRef.current;
      if (!video || video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
        scheduleNext(SCAN_INTERVAL_MS);
        return;
      }
      try {
        const scale = Math.min(
          1,
          MAX_SCAN_DIMENSION / Math.max(video.videoWidth, video.videoHeight),
        );
        const width = Math.max(2, Math.round(video.videoWidth * scale));
        const height = Math.max(2, Math.round(video.videoHeight * scale));
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) {
          scheduleNext(SCAN_INTERVAL_MS);
          return;
        }
        ctx.drawImage(video, 0, 0, width, height);

        let text: string | null = null;
        const detector = nativeDetectorRef.current;
        if (detector) {
          const outcome = await detector.detect(canvas);
          if (outcome.failed) {
            nativeDetectorRef.current = null; // permanently downgrade to jsqr
          } else {
            text = outcome.text;
          }
        }
        if (!nativeDetectorRef.current && text === null) {
          const imageData = ctx.getImageData(0, 0, width, height);
          text = await decodeImageDataQr(imageData);
        }
        handleText(text);
      } catch {
        // Frame-level failure (e.g. detached video): keep scanning quietly.
      }
      scheduleNext(SCAN_INTERVAL_MS);
    };

    const start = async () => {
      const blocker = cameraAvailabilityBlocker();
      if (blocker) {
        if (isStale()) return;
        setPhase("unavailable");
        setCameraError(blocker);
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: "environment" } },
          audio: false,
        });
        if (isStale()) {
          for (const track of stream.getTracks()) {
            track.stop();
          }
          return;
        }
        streamRef.current = stream;
        let video = videoRef.current;
        for (let attempt = 0; !video && attempt < 10 && !isStale(); attempt += 1) {
          await new Promise<void>((resolve) => {
            if (typeof requestAnimationFrame === "function") {
              requestAnimationFrame(() => resolve());
            } else {
              setTimeout(resolve, 16);
            }
          });
          video = videoRef.current;
        }
        if (isStale()) return;
        if (!video) {
          stopAll();
          setPhase("unavailable");
          setCameraError("The camera preview could not be rendered. Use the photo option below instead.");
          return;
        }
        video.srcObject = stream;
        try {
          await video.play();
        } catch {
          // Autoplay rejection is non-fatal (muted + playsInline usually allow it).
        }
        if (isStale()) return;
        setPhase("scanning");
        scheduleNext(0);
      } catch (err) {
        if (isStale()) return;
        setPhase("unavailable");
        setCameraError(mapCameraError(err));
      }
    };

    void start();

    return () => {
      cancelled = true;
      stopAll();
    };
  }, [open, allowCodeOnly]);

  const handlePhotoFile = async (file: File | null | undefined) => {
    if (!file || photoBusy) return;
    setPhotoBusy(true);
    setPhotoError(null);
    try {
      const bitmap = await createImageBitmap(file);
      try {
        const scale = Math.min(
          1,
          MAX_PHOTO_DIMENSION / Math.max(bitmap.width, bitmap.height),
        );
        const width = Math.max(1, Math.round(bitmap.width * scale));
        const height = Math.max(1, Math.round(bitmap.height * scale));
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          setPhotoError("Could not read the selected image. Try a different photo.");
          return;
        }
        ctx.drawImage(bitmap, 0, 0, width, height);
        const imageData = ctx.getImageData(0, 0, width, height);
        const text = await decodeImageDataQr(imageData);
        if (!text) {
          setPhotoError("No QR code found in that image. Try a clearer, closer photo of the QR code.");
          return;
        }
        const payload = resolveScannedPairingPayload(text, { allowCodeOnly });
        if (!payload.ok) {
          setPhotoError(payload.error);
          return;
        }
        onDetectedRef.current(payload);
      } finally {
        bitmap.close?.();
      }
    } catch {
      setPhotoError("Could not read the selected image. Try a different photo.");
    } finally {
      setPhotoBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onOpenChange(false);
      }}
    >
      <DialogContent
        title="Scan pairing QR code"
        onClose={() => onOpenChange(false)}
        className="max-w-md"
      >
        <div className="space-y-3">
          {phase !== "unavailable" ? (
            <div className="space-y-2.5">
              <div className="relative min-h-[220px] overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--canvas)]">
                <video
                  ref={videoRef}
                  muted
                  playsInline
                  autoPlay
                  className={
                    phase === "scanning"
                      ? "block h-auto max-h-[50vh] w-full object-cover"
                      : "block h-[220px] w-full object-cover opacity-0"
                  }
                />
                {phase === "starting" ? (
                  <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-4 py-10 text-center">
                    <ScanLine className="h-6 w-6 text-[var(--muted-foreground)]" aria-hidden="true" />
                    <p className="text-xs text-[var(--muted-foreground)]">Requesting camera access…</p>
                  </div>
                ) : (
                  <div
                    className="pointer-events-none absolute inset-0 flex items-center justify-center"
                    aria-hidden="true"
                  >
                    <div className="relative h-48 w-48 sm:h-56 sm:w-56">
                      <span className="absolute left-0 top-0 h-7 w-7 rounded-tl-xl border-l-2 border-t-2 border-[var(--primary)]" />
                      <span className="absolute right-0 top-0 h-7 w-7 rounded-tr-xl border-r-2 border-t-2 border-[var(--primary)]" />
                      <span className="absolute bottom-0 left-0 h-7 w-7 rounded-bl-xl border-b-2 border-l-2 border-[var(--primary)]" />
                      <span className="absolute bottom-0 right-0 h-7 w-7 rounded-br-xl border-b-2 border-r-2 border-[var(--primary)]" />
                    </div>
                  </div>
                )}
              </div>
              {phase === "scanning" ? (
                <p className="text-center text-xs text-[var(--muted-foreground)]">
                  Point camera at the QR code in Settings → Mobile Connect
                </p>
              ) : null}
              {scanError ? (
                <Alert variant="destructive" role="alert">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{scanError}</span>
                </Alert>
              ) : null}
            </div>
          ) : null}

          {phase === "unavailable" ? (
            <div className="space-y-3">
              {cameraError ? (
                <Alert variant="warning" role="alert">
                  <CameraOff className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{cameraError}</span>
                </Alert>
              ) : null}
              <div className="space-y-1.5">
                <label
                  htmlFor="nc-qr-photo-input"
                  className="block text-xs font-medium text-[var(--foreground)]"
                >
                  Choose or take a photo of the QR code
                </label>
                <input
                  id="nc-qr-photo-input"
                  type="file"
                  accept="image/*"
                  capture="environment"
                  disabled={photoBusy}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = "";
                    void handlePhotoFile(file);
                  }}
                  className="block w-full cursor-pointer rounded-lg border border-dashed border-[var(--border-strong)] bg-[var(--canvas)] px-3 py-2.5 text-xs text-[var(--muted-foreground)] file:mr-3 file:cursor-pointer file:rounded-md file:border file:border-[var(--border-strong)] file:bg-[var(--surface-raised)] file:px-2.5 file:py-1.5 file:text-xs file:text-[var(--foreground)] disabled:cursor-default disabled:opacity-60"
                />
                {photoBusy ? (
                  <p className="text-[11px] text-[var(--muted-foreground)]">Decoding image…</p>
                ) : null}
                {photoError ? (
                  <Alert variant="destructive" role="alert">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>{photoError}</span>
                  </Alert>
                ) : null}
              </div>
            </div>
          ) : null}

          <div className="flex justify-end pt-1">
            <Button variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}