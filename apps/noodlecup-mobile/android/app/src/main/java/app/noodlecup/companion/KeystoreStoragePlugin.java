package app.noodlecup.companion;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.Key;
import java.security.KeyStore;
import java.security.KeyStoreException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Set;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * First-party Capacitor plugin ("KeystoreStorage") backing
 * {@code secureStorage.ts}. Values are encrypted with an AndroidKeyStore
 * AES-256-GCM key and stored as {@code v1:<iv>:<ciphertext+tag>} envelopes in
 * app-private SharedPreferences (see docs/mobile-android-keystore-blueprint.md).
 *
 * SECURITY: values are never logged and never appear in exception messages;
 * error messages contain the storage key name and exception class only.
 * The decrypt path never generates keys, so corruption can never silently
 * downgrade to "fresh empty storage" or plaintext.
 */
@CapacitorPlugin(name = "KeystoreStorage")
public class KeystoreStoragePlugin extends Plugin {

    static final String KEYSTORE_PROVIDER = "AndroidKeyStore";
    static final String KEY_ALIAS = "app.noodlecup.companion.secure_storage";
    static final String PREFS_NAME = "noodlecup_secure_storage";
    static final String TRANSFORMATION = "AES/GCM/NoPadding";
    static final int KEY_SIZE_BITS = 256;
    static final int GCM_TAG_LENGTH_BITS = 128;

    static final String ERROR_INVALID_ARGUMENT = "invalid_argument";
    static final String ERROR_KEYSTORE = "keystore_error";
    static final String ERROR_DECRYPTION_FAILED = "decryption_failed";
    static final String ERROR_WRITE_FAILED = "storage_write_failed";

    /** All storage operations are serialized on this lock (Cipher/Keystore are not thread-safe). */
    private final Object lock = new Object();

    private KeystoreStorageEnvelope envelope;

    @Override
    public void load() {
        // android.util.Base64 (API 1+): keeps minSdkVersion 23; java.util.Base64 needs API 26.
        envelope = new KeystoreStorageEnvelope(
                data -> Base64.encodeToString(data, Base64.NO_WRAP),
                data -> Base64.decode(data, Base64.NO_WRAP));
    }

    @PluginMethod
    public void get(PluginCall call) {
        String key = validKey(call);
        if (key == null) {
            return;
        }
        synchronized (lock) {
            String envelopeText;
            try {
                envelopeText = prefs().getString(key, null);
            } catch (ClassCastException e) {
                call.reject("stored entry for \"" + key + "\" is not an encrypted envelope",
                        ERROR_DECRYPTION_FAILED);
                return;
            }
            if (envelopeText == null) {
                call.resolve(absentResult());
                return;
            }
            SecretKey keystoreKey;
            try {
                keystoreKey = loadExistingKey();
            } catch (GeneralSecurityException e) {
                call.reject("keystore key unavailable for \"" + key + "\": "
                        + e.getClass().getSimpleName(), ERROR_KEYSTORE);
                return;
            }
            try {
                KeystoreStorageEnvelope.Decoded decoded = envelope.decode(envelopeText);
                Cipher cipher = Cipher.getInstance(TRANSFORMATION);
                cipher.init(Cipher.DECRYPT_MODE, keystoreKey,
                        new GCMParameterSpec(GCM_TAG_LENGTH_BITS, decoded.iv));
                byte[] plain = cipher.doFinal(decoded.ciphertextWithTag);
                JSObject result = new JSObject();
                result.put("value", new String(plain, StandardCharsets.UTF_8));
                call.resolve(result);
            } catch (GeneralSecurityException | IllegalArgumentException e) {
                // Includes AEADBadTagException and KeyPermanentlyInvalidatedException.
                call.reject("failed to decrypt \"" + key + "\": " + e.getClass().getSimpleName(),
                        ERROR_DECRYPTION_FAILED);
            }
        }
    }

    @PluginMethod
    public void set(PluginCall call) {
        String key = validKey(call);
        if (key == null) {
            return;
        }
        String value = call.getString("value");
        if (value == null) {
            call.reject("missing \"value\" argument", ERROR_INVALID_ARGUMENT);
            return;
        }
        synchronized (lock) {
            try {
                SecretKey keystoreKey = getOrCreateKey();
                Cipher cipher = Cipher.getInstance(TRANSFORMATION);
                cipher.init(Cipher.ENCRYPT_MODE, keystoreKey);
                byte[] iv = cipher.getIV(); // fresh random IV per write (randomized encryption required)
                if (iv == null || iv.length != KeystoreStorageEnvelope.IV_LENGTH_BYTES) {
                    call.reject("keystore returned an invalid IV", ERROR_KEYSTORE);
                    return;
                }
                byte[] ciphertextWithTag = cipher.doFinal(value.getBytes(StandardCharsets.UTF_8));
                String envelopeText = envelope.encode(iv, ciphertextWithTag);
                commit(call, prefs().edit().putString(key, envelopeText), key);
            } catch (GeneralSecurityException | IllegalArgumentException e) {
                call.reject("keystore encryption failed for \"" + key + "\": "
                        + e.getClass().getSimpleName(), ERROR_KEYSTORE);
            }
        }
    }

    @PluginMethod
    public void delete(PluginCall call) {
        String key = validKey(call);
        if (key == null) {
            return;
        }
        synchronized (lock) {
            commit(call, prefs().edit().remove(key), key);
        }
    }

    @PluginMethod
    public void keys(PluginCall call) {
        synchronized (lock) {
            Set<String> keySet = prefs().getAll().keySet(); // names only, never values
            List<String> sorted = new ArrayList<>(keySet);
            Collections.sort(sorted);
            JSArray keys = new JSArray();
            for (String k : sorted) {
                keys.put(k);
            }
            JSObject result = new JSObject();
            result.put("keys", keys);
            call.resolve(result);
        }
    }

    @PluginMethod
    public void clear(PluginCall call) {
        synchronized (lock) {
            commit(call, prefs().edit().clear(), null);
        }
    }

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    /** Validates the "key" argument; rejects the call and returns null when invalid. */
    private String validKey(PluginCall call) {
        String key = call.getString("key");
        try {
            KeystoreStorageEnvelope.requireValidKey(key);
        } catch (IllegalArgumentException e) {
            call.reject("invalid or missing \"key\" argument", ERROR_INVALID_ARGUMENT);
            return null;
        }
        return key;
    }

    /** Applies an edit and commits it synchronously; rejects with storage_write_failed on failure. */
    private void commit(PluginCall call, SharedPreferences.Editor editor, String key) {
        boolean committed = editor.commit();
        if (committed) {
            call.resolve();
        } else {
            call.reject("SharedPreferences commit failed"
                    + (key != null ? " for \"" + key + "\"" : ""), ERROR_WRITE_FAILED);
        }
    }

    private KeyStore openKeyStore() throws GeneralSecurityException {
        KeyStore keyStore = KeyStore.getInstance(KEYSTORE_PROVIDER);
        try {
            keyStore.load(null);
        } catch (IOException e) {
            // IOException is not a GeneralSecurityException; normalize so callers
            // can map every Keystore access failure to keystore_error.
            throw new KeyStoreException("failed to open " + KEYSTORE_PROVIDER + ": "
                    + e.getClass().getSimpleName());
        }
        return keyStore;
    }

    /**
     * Loads the existing wrapping key only — never generates one. A missing or
     * unusable key with ciphertext present is a hard error, never a downgrade.
     */
    private SecretKey loadExistingKey() throws GeneralSecurityException {
        Key key = openKeyStore().getKey(KEY_ALIAS, null);
        if (!(key instanceof SecretKey)) {
            throw new KeyStoreException("keystore key \"" + KEY_ALIAS + "\" is missing or unusable");
        }
        return (SecretKey) key;
    }

    private SecretKey getOrCreateKey() throws GeneralSecurityException {
        KeyStore keyStore = openKeyStore();
        Key existing = keyStore.getKey(KEY_ALIAS, null);
        if (existing instanceof SecretKey) {
            return (SecretKey) existing;
        }
        if (existing != null) {
            // Wrong key type under our alias — replace it.
            keyStore.deleteEntry(KEY_ALIAS);
        }
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE_PROVIDER);
        generator.init(new KeyGenParameterSpec.Builder(KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(KEY_SIZE_BITS)
                .setRandomizedEncryptionRequired(true)
                .build());
        return generator.generateKey();
    }

    private JSObject absentResult() {
        JSObject result = new JSObject();
        result.put("value", JSONObject.NULL); // explicit null in the JS bridge
        return result;
    }
}
