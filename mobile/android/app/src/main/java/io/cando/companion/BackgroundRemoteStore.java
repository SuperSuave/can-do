package io.cando.companion;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.util.Log;

import java.nio.charset.StandardCharsets;
import java.security.KeyStore;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * SharedPreferences config for the native Remote background monitor (LAN / MQTT).
 * Written from JS through PaakBackgroundPlugin.configure() before the app backgrounds.
 * The MQTT password is encrypted with an Android Keystore AES-GCM key at rest.
 */
public final class BackgroundRemoteStore {
    private static final String TAG = "CanDoBgRemote";
    private static final String PREFS_NAME = "can_do_bg_remote_prefs";
    private static final String KEY_TRANSPORT = "transport_mode";
    private static final String KEY_LAN_BASE_URL = "lan_base_url";
    private static final String KEY_MQTT_URL = "mqtt_url";
    private static final String KEY_MQTT_USERNAME = "mqtt_username";
    private static final String KEY_MQTT_PASSWORD_ENC = "mqtt_password_enc";
    private static final String KEY_MQTT_TOPIC_PREFIX = "mqtt_topic_prefix";
    private static final String KEY_MQTT_DEVICE_ID = "mqtt_device_id";

    private static final String KEYSTORE = "AndroidKeyStore";
    private static final String KEY_ALIAS = "cando_bg_remote_password";
    private static final String TRANSFORMATION = "AES/GCM/NoPadding";
    private static final int GCM_TAG_BITS = 128;

    private BackgroundRemoteStore() {
    }

    public static void saveConfig(
        Context context,
        String transportMode,
        String lanBaseUrl,
        String mqttUrl,
        String mqttUsername,
        String mqttPassword,
        String mqttTopicPrefix,
        String mqttDeviceId
    ) {
        String mode = normalizeTransport(transportMode);
        String lan = BackgroundMonitor.normalizeLanBaseUrl(lanBaseUrl);
        String prefix = BackgroundMonitor.normalizeTopicPrefix(mqttTopicPrefix);
        String encryptedPassword = encryptPassword(mqttPassword != null ? mqttPassword : "");
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_TRANSPORT, mode)
            .putString(KEY_LAN_BASE_URL, lan)
            .putString(KEY_MQTT_URL, mqttUrl != null ? mqttUrl.trim() : "")
            .putString(KEY_MQTT_USERNAME, mqttUsername != null ? mqttUsername.trim() : "")
            .putString(KEY_MQTT_PASSWORD_ENC, encryptedPassword)
            .putString(KEY_MQTT_TOPIC_PREFIX, prefix)
            .putString(KEY_MQTT_DEVICE_ID, mqttDeviceId != null ? mqttDeviceId.trim() : "")
            .apply();
    }

    public static String getTransportMode(Context context) {
        return normalizeTransport(prefs(context).getString(KEY_TRANSPORT, "ble"));
    }

    public static String getLanBaseUrl(Context context) {
        return prefs(context).getString(KEY_LAN_BASE_URL, "");
    }

    public static String getMqttUrl(Context context) {
        return prefs(context).getString(KEY_MQTT_URL, "");
    }

    public static String getMqttUsername(Context context) {
        return prefs(context).getString(KEY_MQTT_USERNAME, "");
    }

    public static String getMqttPassword(Context context) {
        return decryptPassword(prefs(context).getString(KEY_MQTT_PASSWORD_ENC, ""));
    }

    public static String getMqttTopicPrefix(Context context) {
        return BackgroundMonitor.normalizeTopicPrefix(
            prefs(context).getString(KEY_MQTT_TOPIC_PREFIX, "cando")
        );
    }

    public static String getMqttDeviceId(Context context) {
        return prefs(context).getString(KEY_MQTT_DEVICE_ID, "");
    }

    private static String normalizeTransport(String raw) {
        if ("lan".equalsIgnoreCase(raw)) return "lan";
        if ("mqtt".equalsIgnoreCase(raw)) return "mqtt";
        return "ble";
    }

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    private static String encryptPassword(String plain) {
        if (plain == null || plain.isEmpty()) return "";
        try {
            SecretKey key = getOrCreateKey();
            Cipher cipher = Cipher.getInstance(TRANSFORMATION);
            cipher.init(Cipher.ENCRYPT_MODE, key);
            byte[] iv = cipher.getIV();
            byte[] encrypted = cipher.doFinal(plain.getBytes(StandardCharsets.UTF_8));
            return Base64.encodeToString(iv, Base64.NO_WRAP)
                + ":"
                + Base64.encodeToString(encrypted, Base64.NO_WRAP);
        } catch (Exception e) {
            Log.w(TAG, "MQTT password encryption failed", e);
            return "";
        }
    }

    private static String decryptPassword(String stored) {
        if (stored == null || stored.isEmpty()) return "";
        try {
            int sep = stored.indexOf(':');
            if (sep <= 0 || sep >= stored.length() - 1) return "";
            byte[] iv = Base64.decode(stored.substring(0, sep), Base64.NO_WRAP);
            byte[] encrypted = Base64.decode(stored.substring(sep + 1), Base64.NO_WRAP);
            SecretKey key = getOrCreateKey();
            Cipher cipher = Cipher.getInstance(TRANSFORMATION);
            cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(GCM_TAG_BITS, iv));
            return new String(cipher.doFinal(encrypted), StandardCharsets.UTF_8);
        } catch (Exception e) {
            Log.w(TAG, "MQTT password decryption failed", e);
            return "";
        }
    }

    private static SecretKey getOrCreateKey() throws Exception {
        KeyStore keyStore = KeyStore.getInstance(KEYSTORE);
        keyStore.load(null);
        KeyStore.Entry existing = keyStore.getEntry(KEY_ALIAS, null);
        if (existing instanceof KeyStore.SecretKeyEntry) {
            return ((KeyStore.SecretKeyEntry) existing).getSecretKey();
        }
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE);
        KeyGenParameterSpec spec = new KeyGenParameterSpec.Builder(
            KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build();
        generator.init(spec);
        return generator.generateKey();
    }
}
