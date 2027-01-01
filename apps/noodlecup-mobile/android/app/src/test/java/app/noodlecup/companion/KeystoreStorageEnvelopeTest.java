package app.noodlecup.companion;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import org.junit.Before;
import org.junit.Test;

import java.nio.charset.StandardCharsets;
import java.util.Base64;

/**
 * Pure-JUnit tests for {@link KeystoreStorageEnvelope} (no Android framework,
 * no Robolectric — base64 comes from java.util.Base64 via the injected
 * Encoder/Decoder).
 */
public class KeystoreStorageEnvelopeTest {

    private static final byte[] IV = new byte[] {
            0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11,
    };
    /** 28 bytes — longer than the 16-byte minimum (GCM tag). */
    private static final byte[] CIPHERTEXT = "ciphertext-with-16-bytes-tag".getBytes(StandardCharsets.UTF_8);

    private KeystoreStorageEnvelope envelope;

    @Before
    public void setUp() {
        envelope = new KeystoreStorageEnvelope(
                data -> Base64.getEncoder().encodeToString(data),
                data -> Base64.getDecoder().decode(data));
    }

    private static String b64(byte[] data) {
        return Base64.getEncoder().encodeToString(data);
    }

    @Test
    public void roundtrip_encodesAndDecodes() {
        String encoded = envelope.encode(IV, CIPHERTEXT);
        assertTrue(encoded.startsWith("v1:"));
        assertEquals(3, encoded.split(":").length);
        KeystoreStorageEnvelope.Decoded decoded = envelope.decode(encoded);
        assertArrayEquals(IV, decoded.iv);
        assertArrayEquals(CIPHERTEXT, decoded.ciphertextWithTag);
    }

    @Test
    public void decode_acceptsIndependentDecoderInstance() {
        // Same format must decode even when encoded elsewhere (plugin/prod path).
        String encoded = "v1:" + b64(IV) + ":" + b64(CIPHERTEXT);
        KeystoreStorageEnvelope.Decoded decoded = envelope.decode(encoded);
        assertArrayEquals(IV, decoded.iv);
    }

    @Test
    public void encode_rejectsWrongIvLength() {
        assertThrows(IllegalArgumentException.class, () -> envelope.encode(new byte[11], CIPHERTEXT));
        assertThrows(IllegalArgumentException.class, () -> envelope.encode(new byte[13], CIPHERTEXT));
    }

    @Test
    public void encode_rejectsNullParts() {
        // requireNonNull contract; the plugin null-checks the IV before calling encode.
        assertThrows(NullPointerException.class, () -> envelope.encode(null, CIPHERTEXT));
        assertThrows(NullPointerException.class, () -> envelope.encode(IV, null));
    }

    @Test
    public void encode_rejectsShortCiphertext() {
        assertThrows(IllegalArgumentException.class, () -> envelope.encode(IV, new byte[15]));
    }

    @Test
    public void decode_rejectsUnsupportedVersion() {
        String encoded = "v2:" + b64(IV) + ":" + b64(CIPHERTEXT);
        IllegalArgumentException e = assertThrows(IllegalArgumentException.class,
                () -> envelope.decode(encoded));
        assertTrue(e.getMessage(), e.getMessage().contains("version"));
    }

    @Test
    public void decode_rejectsWrongPartCount() {
        assertThrows(IllegalArgumentException.class, () -> envelope.decode("v1:onlytwo"));
        assertThrows(IllegalArgumentException.class, () -> envelope.decode("v1:a:b:c"));
        assertThrows(IllegalArgumentException.class, () -> envelope.decode(""));
    }

    @Test
    public void decode_rejectsNullEnvelope() {
        assertThrows(IllegalArgumentException.class, () -> envelope.decode(null));
    }

    @Test
    public void decode_rejectsInvalidBase64() {
        assertThrows(IllegalArgumentException.class,
                () -> envelope.decode("v1:!!!not-base64!!!:" + b64(CIPHERTEXT)));
    }

    @Test
    public void decode_rejectsShortIv() {
        assertThrows(IllegalArgumentException.class,
                () -> envelope.decode("v1:" + b64(new byte[11]) + ":" + b64(CIPHERTEXT)));
    }

    @Test
    public void decode_rejectsShortCiphertext() {
        assertThrows(IllegalArgumentException.class,
                () -> envelope.decode("v1:" + b64(IV) + ":" + b64(new byte[15])));
    }

    @Test
    public void requireValidKey_rejectsNullEmptyAndBlank() {
        assertThrows(IllegalArgumentException.class, () -> KeystoreStorageEnvelope.requireValidKey(null));
        assertThrows(IllegalArgumentException.class, () -> KeystoreStorageEnvelope.requireValidKey(""));
        assertThrows(IllegalArgumentException.class, () -> KeystoreStorageEnvelope.requireValidKey("   "));
    }

    @Test
    public void requireValidKey_acceptsRealKeys() {
        KeystoreStorageEnvelope.requireValidKey("noodlecup-mobile:identity-private-jwk");
        KeystoreStorageEnvelope.requireValidKey("noodlecup-mobile:pending-pair-code");
    }
}
