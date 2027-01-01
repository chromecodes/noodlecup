import { describe, expect, it } from "vitest";
import {
  DEFAULT_PAD_BUCKETS,
  base64UrlToBytes,
  bytesToBase64Url,
  bytesToUtf8,
  concatBytes,
  constantTimeEqual,
  deriveSasCode,
  padToBucket,
  unpadFromBucket,
  utf8ToBytes,
  zeroizeBytes,
} from "./encoding.js";
import { sha256 } from "./crypto.js";

describe("base64url codec", () => {
  it("encodes known vectors", () => {
    expect(bytesToBase64Url(new Uint8Array(0))).toBe("");
    expect(bytesToBase64Url(new Uint8Array([0, 0, 0]))).toBe("AAAA");
    expect(bytesToBase64Url(new Uint8Array([255, 255, 255]))).toBe("____");
    // "foobar" standard base64 = Zm9vYmFy (all URL-safe already)
    expect(bytesToBase64Url(utf8ToBytes("foobar"))).toBe("Zm9vYmFy");
    // "foob" standard base64 = Zm9vYg== → unpadded base64url Zm9vYg
    expect(bytesToBase64Url(utf8ToBytes("foob"))).toBe("Zm9vYg");
  });

  it("decodes known vectors", () => {
    expect(Array.from(base64UrlToBytes("AAAA"))).toEqual([0, 0, 0]);
    expect(bytesToUtf8(base64UrlToBytes("Zm9vYmFy"))).toBe("foobar");
    expect(bytesToUtf8(base64UrlToBytes("Zm9vYg"))).toBe("foob");
  });

  it("tolerates trailing = padding on decode but never emits it", () => {
    expect(bytesToUtf8(base64UrlToBytes("Zm9vYg=="))).toBe("foob");
    const encoded = bytesToBase64Url(utf8ToBytes("foob"));
    expect(encoded.includes("=")).toBe(false);
  });

  it("round-trips random bytes of every length 0..80", () => {
    for (let len = 0; len <= 80; len += 1) {
      const bytes = new Uint8Array(len);
      for (let i = 0; i < len; i += 1) bytes[i] = (i * 37 + len * 13) % 256;
      const decoded = base64UrlToBytes(bytesToBase64Url(bytes));
      expect(Array.from(decoded)).toEqual(Array.from(bytes));
    }
  });

  it("round-trips cryptographically random buffers", () => {
    for (let i = 0; i < 32; i += 1) {
      const bytes = new Uint8Array(64);
      globalThis.crypto.getRandomValues(bytes);
      expect(Array.from(base64UrlToBytes(bytesToBase64Url(bytes)))).toEqual(
        Array.from(bytes),
      );
    }
  });

  it("rejects invalid characters, standard-base64 alphabet and bad lengths", () => {
    expect(() => base64UrlToBytes("ab$d")).toThrow(/invalid base64url/);
    expect(() => base64UrlToBytes("a+b/c")).toThrow(/invalid base64url/);
    expect(() => base64UrlToBytes("A")).toThrow(/invalid base64url length/);
    expect(() => base64UrlToBytes("foob r")).toThrow(/invalid base64url/);
    expect(() => base64UrlToBytes("🎉")).toThrow(/invalid base64url/);
  });
});

describe("concatBytes", () => {
  it("concatenates in order, including empty parts", () => {
    expect(Array.from(concatBytes())).toEqual([]);
    expect(Array.from(concatBytes(new Uint8Array([1]), new Uint8Array(), new Uint8Array([2, 3])))).toEqual([
      1, 2, 3,
    ]);
    const a = utf8ToBytes("hello");
    const b = utf8ToBytes("world");
    expect(bytesToUtf8(concatBytes(a, b))).toBe("helloworld");
  });

  it("does not alias inputs", () => {
    const a = new Uint8Array([1, 2, 3]);
    const out = concatBytes(a);
    a[0] = 99;
    expect(out[0]).toBe(1);
  });
});

describe("constantTimeEqual", () => {
  it("matches equal strings and byte arrays", () => {
    expect(constantTimeEqual("123456", "123456")).toBe(true);
    expect(constantTimeEqual("", "")).toBe(true);
    expect(constantTimeEqual(utf8ToBytes("abc"), utf8ToBytes("abc"))).toBe(true);
    expect(constantTimeEqual("abc", utf8ToBytes("abc"))).toBe(true);
  });

  it("rejects differing content and lengths", () => {
    expect(constantTimeEqual("123456", "123457")).toBe(false);
    expect(constantTimeEqual("123456", "12345")).toBe(false);
    expect(constantTimeEqual(utf8ToBytes("abd"), utf8ToBytes("abc"))).toBe(false);
    expect(constantTimeEqual("", "x")).toBe(false);
  });
});

describe("deriveSasCode", () => {
  it("produces a stable 6-digit code from a transcript hash", async () => {
    const hash = await sha256(utf8ToBytes("transcript-a"));
    const code = deriveSasCode(hash);
    expect(code).toMatch(/^\d{6}$/);
    expect(deriveSasCode(hash)).toBe(code);
  });

  it("distinguishes different transcripts (fixed inputs)", async () => {
    const a = deriveSasCode(await sha256(utf8ToBytes("transcript-a")));
    const b = deriveSasCode(await sha256(utf8ToBytes("transcript-b")));
    const c = deriveSasCode(await sha256(utf8ToBytes("transcript-c")));
    expect(a === b && b === c).toBe(false);
  });

  it("rejects short hashes", () => {
    expect(() => deriveSasCode(new Uint8Array(7))).toThrow(/at least 8 bytes/);
  });
});

describe("bucket padding", () => {
  it("round-trips small payloads into the first bucket", () => {
    const payload = utf8ToBytes("hello");
    const padded = padToBucket(payload);
    expect(padded.length).toBe(256);
    expect(Array.from(unpadFromBucket(padded))).toEqual(Array.from(payload));
  });

  it("picks the smallest bucket that fits (boundary math)", () => {
    // 250 + 3 = 253 → bucket 256 with 3 bytes of filler
    expect(padToBucket(new Uint8Array(250)).length).toBe(256);
    // 253 + 3 = 256 → exact bucket fit, zero filler
    expect(padToBucket(new Uint8Array(253)).length).toBe(256);
    // 254 + 3 = 257 → next bucket
    expect(padToBucket(new Uint8Array(254)).length).toBe(512);
    // 0-byte payload still carries the u24 prefix inside a bucket
    expect(padToBucket(new Uint8Array(0)).length).toBe(256);
  });

  it("round-trips every bucket boundary and oversized payloads", () => {
    const largest = DEFAULT_PAD_BUCKETS[DEFAULT_PAD_BUCKETS.length - 1] as number;
    for (const size of [0, 1, 255, 256, 1023, 4096, largest - 4, largest - 3, 200_000]) {
      // Deterministic fill (getRandomValues caps at 64 KiB).
      const payload = new Uint8Array(size);
      for (let i = 0; i < size; i += 1) payload[i] = (i * 31 + size * 7) % 256;
      const padded = padToBucket(payload);
      const expectedLength =
        size + 3 > largest ? size + 3 : DEFAULT_PAD_BUCKETS.find((b) => b >= size + 3) ?? size + 3;
      expect(padded.length).toBe(expectedLength);
      expect(Array.from(unpadFromBucket(padded))).toEqual(Array.from(payload));
    }
  });

  it("uses zero filler when the payload exactly fits a bucket", () => {
    const payload = new Uint8Array(253); // 253 + 3 = 256
    const padded = padToBucket(payload);
    expect(padded.length).toBe(256);
    expect(Array.from(unpadFromBucket(padded))).toEqual(Array.from(payload));
  });

  it("rejects payloads beyond the u24 length prefix", () => {
    expect(() => padToBucket(new Uint8Array(0xff_ff_ff))).toThrow(/u24 length prefix/);
  });

  it("throws on corrupt/truncated padding", () => {
    const padded = padToBucket(utf8ToBytes("hello"));
    expect(() => unpadFromBucket(padded.slice(0, 2))).toThrow(/length prefix/);
    // Length prefix lies about available bytes.
    const lying = new Uint8Array([0x00, 0xff, 0xff, 1, 2, 3]);
    expect(() => unpadFromBucket(lying)).toThrow(/exceeds buffer/);
  });
});

describe("zeroizeBytes", () => {
  it("fills the buffer with zeros", () => {
    const bytes = new Uint8Array([1, 2, 3, 4]);
    zeroizeBytes(bytes);
    expect(Array.from(bytes)).toEqual([0, 0, 0, 0]);
  });
});
