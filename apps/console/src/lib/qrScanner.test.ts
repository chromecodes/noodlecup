import { afterEach, describe, expect, it } from "vitest";
import QRCode from "qrcode";
import {
  createNativeQrDetector,
  decodeImageDataQr,
  resolveScannedPairingPayload,
  supportsNativeQrDetection,
  type QrImageSource,
} from "./qrScanner.js";

// Server pairing secrets are `randomToken(24)` → 32-char base64url.
const CODE = "vH6wQ2mL9xKp4Rt7YbN3sD8fG1jU5eZ0";
const HTTPS_LINK = `https://box.tail.ts.net/pair#code=${CODE}`;

function expectFailure(result: ReturnType<typeof resolveScannedPairingPayload>): string {
  expect(result.ok).toBe(false);
  if (result.ok) throw new Error("unreachable");
  expect(result.error.length).toBeGreaterThan(10);
  return result.error;
}

/**
 * Rasterize a real QR matrix into RGBA pixels (pure JS — no canvas needed),
 * with a quiet zone, so `decodeImageDataQr` can round-trip real QR codes.
 */
function rasterizeQr(value: string, scale = 4, quiet = 4): QrImageSource {
  const qr = QRCode.create(value, { errorCorrectionLevel: "M" });
  const count = qr.modules.size;
  const dim = (count + quiet * 2) * scale;
  // White background incl. alpha = 255 for every pixel.
  const data = new Uint8ClampedArray(dim * dim * 4).fill(255);
  for (let row = 0; row < count; row += 1) {
    for (let col = 0; col < count; col += 1) {
      if (!qr.modules.get(row, col)) continue;
      for (let dy = 0; dy < scale; dy += 1) {
        for (let dx = 0; dx < scale; dx += 1) {
          const x = (col + quiet) * scale + dx;
          const y = (row + quiet) * scale + dy;
          const idx = (y * dim + x) * 4;
          data[idx] = 0;
          data[idx + 1] = 0;
          data[idx + 2] = 0;
        }
      }
    }
  }
  return { data, width: dim, height: dim };
}

describe("resolveScannedPairingPayload", () => {
  it("accepts a full HTTPS pairing URL with #code= hash", () => {
    const result = resolveScannedPairingPayload(HTTPS_LINK);
    expect(result).toEqual({ ok: true, serverBaseUrl: "https://box.tail.ts.net", code: CODE });
  });

  it("accepts a loopback HTTP pairing URL (localhost, 127.0.0.1, ::1)", () => {
    for (const host of ["http://localhost:4317", "http://127.0.0.1:4317", "http://[::1]:4317"]) {
      const result = resolveScannedPairingPayload(`${host}/pair#code=${CODE}`);
      expect(result).toEqual({ ok: true, serverBaseUrl: host, code: CODE });
    }
  });

  it("rejects plain HTTP on a non-loopback host with an honest HTTPS pointer", () => {
    const error = expectFailure(
      resolveScannedPairingPayload(`http://192.168.1.50:4317/pair#code=${CODE}`),
    );
    expect(error).toMatch(/HTTPS/i);
    expect(error).not.toContain("192.168.1.50");
  });

  it("rejects non-pairing URLs (wrong path, missing code, unrelated site)", () => {
    expectFailure(resolveScannedPairingPayload("https://box.tail.ts.net/settings#code=abc"));
    expectFailure(resolveScannedPairingPayload("https://box.tail.ts.net/pair"));
    expectFailure(resolveScannedPairingPayload("https://example.com/anything"));
    expectFailure(resolveScannedPairingPayload("https://box.tail.ts.net/pair#code="));
  });

  it("rejects javascript: and data: schemes cleanly", () => {
    const js = expectFailure(resolveScannedPairingPayload("javascript:alert(document.cookie)"));
    expect(js).toMatch(/pairing link/i);
    const data = expectFailure(
      resolveScannedPairingPayload("data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg=="),
    );
    expect(data).toMatch(/pairing link/i);
    expectFailure(resolveScannedPairingPayload(`javascript:void(0)#code=${CODE}`));
  });

  it("supports the ?code= query fallback on /pair paths", () => {
    const result = resolveScannedPairingPayload(`https://box.tail.ts.net/pair?code=${CODE}`);
    expect(result).toEqual({ ok: true, serverBaseUrl: "https://box.tail.ts.net", code: CODE });
  });

  it("decodes percent-encoded hash codes", () => {
    const encoded = encodeURIComponent("ab cd/ef+gh");
    const result = resolveScannedPairingPayload(`https://box.tail.ts.net/pair#code=${encoded}`);
    expect(result).toEqual({ ok: true, serverBaseUrl: "https://box.tail.ts.net", code: "ab cd/ef+gh" });
  });

  it("rejects empty and non-string input", () => {
    expectFailure(resolveScannedPairingPayload(""));
    expectFailure(resolveScannedPairingPayload("   "));
    expectFailure(resolveScannedPairingPayload(null as unknown as string));
    expectFailure(resolveScannedPairingPayload(undefined as unknown as string));
  });

  it("accepts bare codes only in code-only (web/PWA) mode", () => {
    const web = resolveScannedPairingPayload(CODE, { allowCodeOnly: true });
    expect(web).toEqual({ ok: true, serverBaseUrl: null, code: CODE });

    // Native APK mode (allowCodeOnly false / omitted) must reject bare codes.
    expectFailure(resolveScannedPairingPayload(CODE));
    expectFailure(resolveScannedPairingPayload(CODE, { allowCodeOnly: false }));
  });

  it("rejects junk, prose, and 6-digit PINs in code-only mode", () => {
    expectFailure(resolveScannedPairingPayload("hello world", { allowCodeOnly: true }));
    expectFailure(resolveScannedPairingPayload("123456", { allowCodeOnly: true }));
    expectFailure(resolveScannedPairingPayload("A".repeat(10), { allowCodeOnly: true }));
    expectFailure(resolveScannedPairingPayload("A".repeat(200), { allowCodeOnly: true }));
  });

  it("never echoes scanned content back in error messages", () => {
    const secret = "SUPERSECRET-CODE-VALUE-1234567890";
    const error = expectFailure(resolveScannedPairingPayload(`https://evil.example/${secret}`));
    expect(error).not.toContain(secret);
  });
});

describe("decodeImageDataQr", () => {
  it("round-trips a real synthetic QR code of a pairing link", async () => {
    const decoded = await decodeImageDataQr(rasterizeQr(HTTPS_LINK));
    expect(decoded).toBe(HTTPS_LINK);
  });

  it("round-trips a loopback HTTP pairing link QR", async () => {
    const link = `http://127.0.0.1:4317/pair#code=${CODE}`;
    const decoded = await decodeImageDataQr(rasterizeQr(link, 3, 4));
    expect(decoded).toBe(link);
  });

  it("returns null for blank pixels and plain noise", async () => {
    const blank: QrImageSource = {
      data: new Uint8ClampedArray(64 * 64 * 4).fill(255),
      width: 64,
      height: 64,
    };
    expect(await decodeImageDataQr(blank)).toBeNull();

    // Deterministic pseudo-noise (no QR structure).
    const noise = new Uint8ClampedArray(96 * 96 * 4);
    let seed = 123456789;
    for (let i = 0; i < noise.length; i += 4) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      const v = seed % 256;
      noise[i] = v;
      noise[i + 1] = (v * 7) % 256;
      noise[i + 2] = (v * 13) % 256;
      noise[i + 3] = 255;
    }
    expect(await decodeImageDataQr({ data: noise, width: 96, height: 96 })).toBeNull();
  });
});

describe("native BarcodeDetector seam", () => {
  const originalCtor = (globalThis as { BarcodeDetector?: unknown }).BarcodeDetector;

  afterEach(() => {
    if (originalCtor === undefined) {
      delete (globalThis as { BarcodeDetector?: unknown }).BarcodeDetector;
    } else {
      (globalThis as { BarcodeDetector?: unknown }).BarcodeDetector = originalCtor;
    }
  });

  it("reports unsupported cleanly when BarcodeDetector is absent (Node default)", () => {
    expect(supportsNativeQrDetection()).toBe(false);
    expect(createNativeQrDetector()).toBeNull();
  });

  it("uses a native detector when BarcodeDetector exists", async () => {
    class FakeDetector {
      public lastSource: unknown = null;
      constructor(public options?: { formats?: string[] }) {}
      async detect(source: unknown): Promise<Array<{ rawValue?: string }>> {
        this.lastSource = source;
        return [{ rawValue: "https://box.tail.ts.net/pair#code=abc" }];
      }
    }
    (globalThis as { BarcodeDetector?: unknown }).BarcodeDetector = FakeDetector;

    expect(supportsNativeQrDetection()).toBe(true);
    const detector = createNativeQrDetector();
    expect(detector).not.toBeNull();
    const sentinel = { tag: "canvas-source" };
    expect(await detector!.detect(sentinel as unknown as CanvasImageSource)).toEqual({
      text: "https://box.tail.ts.net/pair#code=abc",
      failed: false,
    });
  });

  it("returns null when the native constructor throws", () => {
    (globalThis as { BarcodeDetector?: unknown }).BarcodeDetector = class {
      constructor() {
        throw new Error("not supported on this platform");
      }
    };
    expect(supportsNativeQrDetection()).toBe(true);
    expect(createNativeQrDetector()).toBeNull();
  });

  it("permanently downgrades to null after a detect() failure", async () => {
    let calls = 0;
    (globalThis as { BarcodeDetector?: unknown }).BarcodeDetector = class {
      async detect(): Promise<Array<{ rawValue?: string }>> {
        calls += 1;
        throw new Error("transient native failure");
      }
    };
    const detector = createNativeQrDetector();
    expect(await detector!.detect({} as CanvasImageSource)).toEqual({ text: null, failed: true });
    expect(await detector!.detect({} as CanvasImageSource)).toEqual({ text: null, failed: true });
    expect(calls).toBe(1); // second call short-circuits — no repeated native work
  });
});