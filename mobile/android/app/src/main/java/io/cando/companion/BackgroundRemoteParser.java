package io.cando.companion;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.HashMap;
import java.util.Map;

/**
 * Parsing and gating helpers for native background Remote monitoring (LAN / MQTT).
 * Kept separate from PaakBackgroundService so they can be unit tested on the JVM.
 */
public final class BackgroundRemoteParser {
    private BackgroundRemoteParser() {
    }

    /**
     * Parses the LAN /api/states JSON array into entity -> state strings.
     * Returns null for invalid input, empty arrays, or arrays with no usable string states.
     */
    public static Map<String, String> parseLanStatesJson(String body) {
        if (body == null || body.trim().isEmpty()) return null;
        try {
            JSONArray array = new JSONArray(body);
            Map<String, String> states = new HashMap<>();
            for (int i = 0; i < array.length(); i++) {
                JSONObject item = array.optJSONObject(i);
                if (item == null) continue;
                String entity = item.optString("entity", "");
                if (entity.isEmpty()) continue;
                Object rawState = item.opt("state");
                if (!(rawState instanceof String)) continue;
                states.put(entity, (String) rawState);
            }
            return states.isEmpty() ? null : states;
        } catch (Exception e) {
            return null;
        }
    }

    /**
     * Parses the MQTT device status payload. The firmware publishes plain "online" / "offline"
     * (LWT), and JSON status payloads with an "online" boolean or "state"/"status" string.
     */
    public static boolean parseMqttStatusOnline(String payload) {
        if (payload == null) return false;
        String trimmed = payload.trim();
        if (trimmed.startsWith("{")) {
            try {
                JSONObject obj = new JSONObject(trimmed);
                if (obj.has("online")) {
                    Object value = obj.opt("online");
                    if (value instanceof Boolean) return (Boolean) value;
                }
                if (obj.has("state")) {
                    return "online".equalsIgnoreCase(obj.optString("state", ""));
                }
                if (obj.has("status")) {
                    return "online".equalsIgnoreCase(obj.optString("status", ""));
                }
            } catch (Exception ignored) {
            }
        }
        return "online".equalsIgnoreCase(trimmed);
    }

    /** MQTT state messages are only evaluated when the broker and device are both online. */
    public static boolean shouldEvaluateMqttStates(boolean mqttConnected, boolean mqttDeviceOnline) {
        return mqttConnected && mqttDeviceOnline;
    }
}
