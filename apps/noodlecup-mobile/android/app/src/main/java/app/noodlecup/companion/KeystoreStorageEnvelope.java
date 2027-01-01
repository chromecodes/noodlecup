package app.noodlecup.companion;

import java.util.Objects;

/**
 * Pure-Java codec for the versioned secure-storage envelope:
 *
 * <pre>v1:&lt;base64(iv)&gt;:&lt;base64(ciphertext+GCM-tag)&gt;</pre>
 *
 * Base64 encoding/decoding is injected via {@link Encoder}/{@link Decoder} so
 * this class has zero Android-framework dependencies and runs under plain
 * JUnit (production passes {@code android.util.Base64}, unit tests pass
 * {@code java.util.Base64} — keeps {@code minSdkVersion = 23} compatible).
 *
 * This class never sees plaintext and never performs I/O; it only validates
 * and (de)serializes the envelope bytes handed to it by the plugin.
 */
public final class KeystoreStorageEnvelope {

    /** Injected base64 encoder (must not add line wraps). */
    public interface Encoder {
        String encode(byte[] data);
    }

    /** Injected base64 decoder; must throw IllegalArgumentException on bad input. */
    public interface Decoder {
        byte[] decode(String data);
    }

    public static final String VERSION = "v1";
    public static final char SEPARATOR = ':';
    /** GCM standard IV length in bytes, enforced on decode for defense in depth. */
    public static final int IV_LENGTH_BYTES = 12;
    /** A ciphertext shorter than the 128-bit GCM tag can never be valid. */
    public static final int MIN_CIPHERTEXT_LENGTH_BYTES = 16;

    private final Encoder encoder;
    private final Decoder decoder;

    public KeystoreStorageEnvelope(Encoder encoder, Decoder decoder) {
        this.encoder = Objects.requireNonNull(encoder, "encoder");
        this.decoder = Objects.requireNonNull(decoder, "decoder");
    }

    /** Returns the envelope string for the given IV and ciphertext (tag included). */
    public String encode(byte[] iv, byte[] ciphertextWithTag) {
        validateParts(iv, ciphertextWithTag);
        return VERSION + SEPARATOR + encoder.encode(iv) + SEPARATOR + encoder.encode(ciphertextWithTag);
    }

    /**
     * Decodes and validates an envelope. Throws IllegalArgumentException on
     * null/malformed input, unsupported version, undecodable base64, wrong IV
     * length, or too-short ciphertext.
     */
    public Decoded decode(String envelope) {
        if (envelope == null) {
            throw new IllegalArgumentException("envelope is null");
        }
        String[] parts = envelope.split(String.valueOf(SEPARATOR), -1);
        if (parts.length != 3) {
            throw new IllegalArgumentException(
                    "malformed envelope: expected 3 parts, got " + parts.length);
        }
        if (!VERSION.equals(parts[0])) {
            throw new IllegalArgumentException("unsupported envelope version: " + parts[0]);
        }
        byte[] iv = decoder.decode(parts[1]);
        byte[] ciphertextWithTag = decoder.decode(parts[2]);
        validateParts(iv, ciphertextWithTag);
        return new Decoded(iv, ciphertextWithTag);
    }

    /** Validates a storage key: non-null and non-empty after trim. */
    public static void requireValidKey(String key) {
        if (key == null || key.trim().isEmpty()) {
            throw new IllegalArgumentException("storage key must be a non-empty string");
        }
    }

    private static void validateParts(byte[] iv, byte[] ciphertextWithTag) {
        Objects.requireNonNull(iv, "iv");
        Objects.requireNonNull(ciphertextWithTag, "ciphertextWithTag");
        if (iv.length != IV_LENGTH_BYTES) {
            throw new IllegalArgumentException(
                    "iv must be " + IV_LENGTH_BYTES + " bytes, got " + iv.length);
        }
        if (ciphertextWithTag.length < MIN_CIPHERTEXT_LENGTH_BYTES) {
            throw new IllegalArgumentException(
                    "ciphertext shorter than GCM tag (min " + MIN_CIPHERTEXT_LENGTH_BYTES + " bytes)");
        }
    }

    /** Decoded envelope parts. Arrays are freshly decoded and owned by the caller. */
    public static final class Decoded {
        public final byte[] iv;
        public final byte[] ciphertextWithTag;

        Decoded(byte[] iv, byte[] ciphertextWithTag) {
            this.iv = Objects.requireNonNull(iv);
            this.ciphertextWithTag = Objects.requireNonNull(ciphertextWithTag);
        }
    }
}
