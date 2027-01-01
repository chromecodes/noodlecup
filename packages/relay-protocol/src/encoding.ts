/**
 * Pure byte/encoding helpers for the Noodlecup E2EE relay protocol.
 *
 * Zero environment assumptions beyond `globalThis.crypto.getRandomValues`
 * (used only for padding filler) and the always-available `TextEncoder` /
 * `TextDecoder`. The base64url codec is a pure table implementation so it
 * behaves identically in Node 22+, Chromium, Android WebView and
 * Cloudflare Workers.
 */

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const BASE64URL_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/** 6-bit value per ASCII code; -1 marks "not a base64url character". */
const BASE64URL_DECODE_TABLE: number[] = (() => {
  const table: number[] = new Array<number>(128).fill(-1);
  for (let i = 0; i < BASE64URL_ALPHABET.length; i += 1) {
    table[BASE64URL_ALPHABET.charCodeAt(i)] = i;
  }
  return table;
})();

const PAD_BYTE = 0x3d; // "="

export function utf8ToBytes(text: string): Uint8Array {
  return encoder.encode(text);
}

export function bytesToUtf8(bytes: Uint8Array): string {
  return decoder.decode(bytes);
}

/** Encode bytes as unpadded base64url. Empty input encodes to "". */
export function bytesToBase64Url(bytes: Uint8Array): string {
  let out = "";
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const hasB1 = i + 1 < len;
    const hasB2 = i + 2 < len;
    const b0 = bytes[i] ?? 0;
    const b1 = hasB1 ? (bytes[i + 1] ?? 0) : 0;
    const b2 = hasB2 ? (bytes[i + 2] ?? 0) : 0;
    const n = (b0 << 16) | (b1 << 8) | b2;
    out += BASE64URL_ALPHABET.charAt((n >>> 18) & 63);
    out += BASE64URL_ALPHABET.charAt((n >>> 12) & 63);
    out += hasB1 ? BASE64URL_ALPHABET.charAt((n >>> 6) & 63) : "";
    out += hasB2 ? BASE64URL_ALPHABET.charAt(n & 63) : "";
  }
  return out;
}

/**
 * Decode unpadded base64url. Trailing "=" padding is tolerated but never
 * produced by this package. Standard-base64 "+" and "/" are rejected so a
 * mis-encoded value fails loudly instead of silently corrupting keys.
 */
export function base64UrlToBytes(value: string): Uint8Array {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === PAD_BYTE) {
    end -= 1;
  }
  const remainder = end % 4;
  if (remainder === 1) {
    throw new Error(`invalid base64url length ${end}`);
  }
  const byteLength = Math.floor(end / 4) * 3 + (remainder === 0 ? 0 : remainder - 1);
  const out = new Uint8Array(byteLength);
  let outIndex = 0;
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < end; i += 1) {
    const code = value.charCodeAt(i);
    if (code > 127) {
      throw new Error(`invalid base64url character at index ${i}`);
    }
    const v = BASE64URL_DECODE_TABLE[code];
    if (v === undefined || v < 0) {
      throw new Error(`invalid base64url character at index ${i}`);
    }
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[outIndex] = (acc >>> bits) & 0xff;
      outIndex += 1;
    }
  }
  if (outIndex !== byteLength) {
    throw new Error("base64url decode produced unexpected length");
  }
  return out;
}

/** Concatenate byte arrays into one fresh array. */
export function concatBytes(...parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const part of parts) total += part.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/**
 * Length-safe constant-time comparison for secrets/codes/MACs.
 * Strings are compared as UTF-8 bytes; run time depends only on the longer
 * input, never on where (or whether) they differ.
 */
export function constantTimeEqual(a: string | Uint8Array, b: string | Uint8Array): boolean {
  const ab = typeof a === "string" ? encoder.encode(a) : a;
  const bb = typeof b === "string" ? encoder.encode(b) : b;
  const len = Math.max(ab.length, bb.length);
  let diff = ab.length ^ bb.length;
  for (let i = 0; i < len; i += 1) {
    diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  }
  return diff === 0;
}

/**
 * Derive the 6-digit Short Authentication String (SAS) shown on both UIs
 * from a transcript hash. Uses 64 bits of the SHA-256 transcript reduced
 * modulo 1,000,000 (bias ~5e-14, irrelevant for human comparison).
 */
export function deriveSasCode(transcriptHash: Uint8Array): string {
  if (transcriptHash.length < 8) {
    throw new Error("transcript hash must be at least 8 bytes");
  }
  const view = new DataView(
    transcriptHash.buffer,
    transcriptHash.byteOffset,
    transcriptHash.byteLength,
  );
  const n = view.getBigUint64(0);
  const code = Number(n % 1_000_000n) % 1_000_000;
  return code.toString().padStart(6, "0");
}

/** Default plaintext length buckets for pragmatic frame padding (§2.5). */
export const DEFAULT_PAD_BUCKETS: readonly number[] = [
  256, 512, 1024, 2048, 4096, 8192, 16384, 32768, 65536, 131072,
];

const LENGTH_PREFIX_BYTES = 3; // u24 big-endian original length
const U24_MAX = 0xffffff;

function defaultPadRandom(n: number): Uint8Array {
  const bytes = new Uint8Array(n);
  globalThis.crypto.getRandomValues(bytes);
  return bytes;
}

/**
 * Bucket-pad a plaintext for length-fingerprint resistance.
 *
 * Output is always `[u24 original length][payload][random filler]` sized to
 * the smallest bucket ≥ length + 3 (or exactly length + 3 when no bucket
 * fits), so `unpadFromBucket` is unambiguous for every input.
 */
export function padToBucket(
  payload: Uint8Array,
  buckets: readonly number[] = DEFAULT_PAD_BUCKETS,
  random: (n: number) => Uint8Array = defaultPadRandom,
): Uint8Array {
  if (payload.length > U24_MAX - LENGTH_PREFIX_BYTES) {
    throw new Error(`payload too large for u24 length prefix: ${payload.length}`);
  }
  const paddedLength = payload.length + LENGTH_PREFIX_BYTES;
  let target = paddedLength;
  for (const bucket of buckets) {
    if (bucket >= paddedLength) {
      target = bucket;
      break;
    }
  }
  const out = new Uint8Array(target);
  out[0] = (payload.length >>> 16) & 0xff;
  out[1] = (payload.length >>> 8) & 0xff;
  out[2] = payload.length & 0xff;
  out.set(payload, LENGTH_PREFIX_BYTES);
  if (target > paddedLength) {
    out.set(random(target - paddedLength), paddedLength);
  }
  return out;
}

/** Inverse of `padToBucket`; throws on truncated/corrupt length prefixes. */
export function unpadFromBucket(padded: Uint8Array): Uint8Array {
  if (padded.length < LENGTH_PREFIX_BYTES) {
    throw new Error("padded payload is shorter than the length prefix");
  }
  const len =
    ((padded[0] ?? 0) << 16) | ((padded[1] ?? 0) << 8) | (padded[2] ?? 0);
  if (len + LENGTH_PREFIX_BYTES > padded.length) {
    throw new Error("padded payload length prefix exceeds buffer");
  }
  return padded.slice(LENGTH_PREFIX_BYTES, LENGTH_PREFIX_BYTES + len);
}

/** Best-effort scrub of a sensitive byte buffer (key copies, plaintexts). */
export function zeroizeBytes(bytes: Uint8Array): void {
  bytes.fill(0);
}
