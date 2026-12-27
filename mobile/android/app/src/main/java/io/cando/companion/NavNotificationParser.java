package io.cando.companion;

import java.util.Arrays;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Pure-Java parser translating Android navigation & media notifications (Google Maps,
 * Waze, ABRP, Spotify/YT Music) into compact BLE GATT JSON payloads for CAN Do's
 * hud_nav.c (op="nav") and track_popup.c (op="notify").
 */
public final class NavNotificationParser {
    // Verified E-GMP 0x4CC Navigation.DisplayType codes matching firmware/main/subsystems/hud_nav.h
    // (identical across Standard 0x02 and AR 0x03 HUD modes; turns use 0x0D with direction_deg angle)
    public static final int ICON_NONE = 0x00;
    public static final int ICON_DESTINATION = 0x03;
    public static final int ICON_STRAIGHT = 0x0B;
    public static final int ICON_SLIGHT_RIGHT = 0x0D;
    public static final int ICON_TURN_RIGHT = 0x0D;
    public static final int ICON_SHARP_RIGHT = 0x0D;
    public static final int ICON_SLIGHT_LEFT = 0x0D;
    public static final int ICON_TURN_LEFT = 0x0D;
    public static final int ICON_SHARP_LEFT = 0x0D;
    public static final int ICON_OFFRAMP_RIGHT = 0x11;
    public static final int ICON_OFFRAMP_LEFT = 0x12;
    public static final int ICON_FORK_RIGHT = 0x19;
    public static final int ICON_FORK_LEFT = 0x1A;
    public static final int ICON_ROUNDABOUT_1 = 0x1B;
    public static final int ICON_ROUNDABOUT_2 = 0x1B;
    public static final int ICON_ROUNDABOUT_3 = 0x1B;
    public static final int ICON_ROUNDABOUT_4 = 0x1B;
    public static final int ICON_UTURN_LEFT = 0x1F;
    public static final int ICON_UTURN_RIGHT = 0x1F;

    public static final int MAX_STREET_CHARS = 40;
    public static final int MAX_POPUP_CHARS = 50; // TRACK_POPUP_MAX_TEXT_CODE_UNITS

    private static final Set<String> NAV_PACKAGES = new HashSet<>(Arrays.asList(
        "com.google.android.apps.maps",
        "com.waze",
        "com.iternio.abrpapp",
        "net.osmand",
        "net.osmand.plus",
        "com.here.app.maps"
    ));

    private static final Pattern DIST_PATTERN = Pattern.compile(
        "(\\d+(?:\\.\\d+)?)\\s*(mi|miles|ft|feet|yd|yds|yards|km|kilometers|m|meters)\\b",
        Pattern.CASE_INSENSITIVE
    );

    private NavNotificationParser() {
    }

    public static final class ParsedNav {
        public final int icon;
        public final int directionDeg;
        public final int distanceMeters;
        public final int barGraph;
        public final boolean cameraAlert;
        public final String street;

        public ParsedNav(
            int icon,
            int directionDeg,
            int distanceMeters,
            int barGraph,
            boolean cameraAlert,
            String street
        ) {
            this.icon = icon;
            this.directionDeg = directionDeg;
            this.distanceMeters = distanceMeters;
            this.barGraph = barGraph;
            this.cameraAlert = cameraAlert;
            this.street = street;
        }

        public String signature() {
            return icon + "|" + directionDeg + "|" + distanceMeters + "|" + barGraph + "|" + cameraAlert + "|" + street;
        }
    }

    public static boolean isNavigationPackage(String packageName) {
        return packageName != null && NAV_PACKAGES.contains(packageName);
    }

    public static ParsedNav parseNavigation(String title, String text, String subText) {
        String safeTitle = clean(title);
        String safeText = clean(text);
        String safeSub = clean(subText);
        String combined = (safeTitle + " " + safeText + " " + safeSub).trim();
        if (combined.isEmpty()) {
            return null;
        }

        String lower = combined.toLowerCase(Locale.US);
        int distMeters = parseDistanceMeters(combined);
        int bars = computeCountdownBars(distMeters);
        boolean cameraAlert = lower.contains("speed camera")
            || lower.contains("red light camera")
            || lower.contains("police")
            || lower.contains("radar");

        int icon = ICON_STRAIGHT;
        int dirDeg = 0;

        if (lower.contains("u-turn") || lower.contains("uturn") || lower.contains("make a u turn")) {
            icon = lower.contains("right") ? ICON_UTURN_RIGHT : ICON_UTURN_LEFT;
            dirDeg = 180;
        } else if (lower.contains("roundabout") || lower.contains("rotary")) {
            if (lower.contains("4th") || lower.contains("fourth")) {
                icon = ICON_ROUNDABOUT_4;
            } else if (lower.contains("3rd") || lower.contains("third")) {
                icon = ICON_ROUNDABOUT_3;
            } else if (lower.contains("2nd") || lower.contains("second")) {
                icon = ICON_ROUNDABOUT_2;
            } else {
                icon = ICON_ROUNDABOUT_1;
            }
            dirDeg = 90;
        } else if (lower.contains("exit") || lower.contains("off-ramp") || lower.contains("offramp") || lower.contains("ramp")) {
            if (lower.contains("left")) {
                icon = ICON_OFFRAMP_LEFT;
                dirDeg = 315;
            } else {
                icon = ICON_OFFRAMP_RIGHT;
                dirDeg = 45;
            }
        } else if (lower.contains("keep left") || lower.contains("fork left")) {
            icon = ICON_FORK_LEFT;
            dirDeg = 330;
        } else if (lower.contains("keep right") || lower.contains("fork right")) {
            icon = ICON_FORK_RIGHT;
            dirDeg = 30;
        } else if (lower.contains("sharp left")) {
            icon = ICON_SHARP_LEFT;
            dirDeg = 225;
        } else if (lower.contains("sharp right")) {
            icon = ICON_SHARP_RIGHT;
            dirDeg = 135;
        } else if (lower.contains("slight left") || lower.contains("bear left")) {
            icon = ICON_SLIGHT_LEFT;
            dirDeg = 315;
        } else if (lower.contains("slight right") || lower.contains("bear right")) {
            icon = ICON_SLIGHT_RIGHT;
            dirDeg = 45;
        } else if (lower.contains("arrive") || lower.contains("destination") || lower.contains("reached")) {
            icon = ICON_DESTINATION;
            dirDeg = 0;
        } else if (lower.contains("left")) {
            icon = ICON_TURN_LEFT;
            dirDeg = 270;
        } else if (lower.contains("right")) {
            icon = ICON_TURN_RIGHT;
            dirDeg = 90;
        }

        String street = extractStreetName(safeTitle, safeText);
        return new ParsedNav(icon, dirDeg, distMeters, bars, cameraAlert, street);
    }

    public static int parseDistanceMeters(String text) {
        if (text == null || text.isEmpty()) {
            return 0xFFFF;
        }
        Matcher m = DIST_PATTERN.matcher(text);
        if (!m.find()) {
            return 0xFFFF;
        }
        try {
            double value = Double.parseDouble(m.group(1));
            String unit = m.group(2).toLowerCase(Locale.US);
            double meters;
            if (unit.startsWith("mi")) {
                meters = value * 1609.344;
            } else if (unit.startsWith("ft") || unit.startsWith("feet")) {
                meters = value * 0.3048;
            } else if (unit.startsWith("yd") || unit.startsWith("yard")) {
                meters = value * 0.9144;
            } else if (unit.startsWith("km") || unit.startsWith("kilo")) {
                meters = value * 1000.0;
            } else {
                meters = value;
            }
            long rounded = Math.round(meters);
            if (rounded < 0) return 0;
            if (rounded > 65534) return 65534;
            return (int) rounded;
        } catch (NumberFormatException ignored) {
            return 0xFFFF;
        }
    }

    public static int computeCountdownBars(int distanceMeters) {
        if (distanceMeters < 0 || distanceMeters == 0xFFFF || distanceMeters > 300) {
            return 0x0F; // Inactive / >300m matching hud_nav.c
        }
        int bar = (int) Math.ceil((distanceMeters / 300.0) * 8.0);
        return Math.max(1, Math.min(8, bar));
    }

    public static String extractStreetName(String title, String text) {
        String candidate = !text.isEmpty() ? text : title;
        // Strip leading maneuver phrases like "Turn right onto " / "In 400 ft, turn left onto "
        String cleaned = candidate.replaceFirst(
            "(?i)^(?:in\\s+\\d+(?:\\.\\d+)?\\s*(?:mi|miles|ft|feet|yd|km|m)\\s*,?\\s*)?(?:turn\\s+\\w+|slight\\s+\\w+|sharp\\s+\\w+|keep\\s+\\w+|continue|head\\s+\\w+|take\\s+exit\\s*\\w*)\\s+(?:onto|on|toward|towards)\\s+",
            ""
        ).trim();
        if (cleaned.isEmpty()) {
            cleaned = candidate;
        }
        if (cleaned.length() > MAX_STREET_CHARS) {
            cleaned = cleaned.substring(0, MAX_STREET_CHARS - 1).trim() + "…";
        }
        return cleaned;
    }

    public static String formatMediaPopupText(String title, String artist) {
        String t = clean(title);
        String a = clean(artist);
        if (t.isEmpty()) {
            return null;
        }
        String combined = a.isEmpty() ? ("♪ " + t) : ("♪ " + t + " - " + a);
        if (combined.length() > MAX_POPUP_CHARS) {
            combined = combined.substring(0, MAX_POPUP_CHARS - 1).trim() + "…";
        }
        return combined;
    }

    public static String buildNavJson(int reqId, ParsedNav nav) {
        return "{\"op\":\"nav\",\"id\":" + reqId
            + ",\"icon\":" + nav.icon
            + ",\"direction\":" + nav.directionDeg
            + ",\"distance\":" + nav.distanceMeters
            + ",\"bars\":" + nav.barGraph
            + ",\"camera_alert\":" + nav.cameraAlert
            + ",\"street\":\"" + escapeJson(nav.street) + "\"}";
    }

    public static String buildNavClearJson(int reqId) {
        return "{\"op\":\"nav\",\"id\":" + reqId + ",\"action\":\"clear\"}";
    }

    public static String buildNotifyJson(int reqId, String message, String level, int holdMs) {
        String cleanMsg = clean(message);
        if (cleanMsg.length() > MAX_POPUP_CHARS) {
            cleanMsg = cleanMsg.substring(0, MAX_POPUP_CHARS - 1).trim() + "…";
        }
        String cleanLvl = (level != null && !level.trim().isEmpty()) ? level.trim() : "info";
        return "{\"op\":\"notify\",\"id\":" + reqId
            + ",\"message\":\"" + escapeJson(cleanMsg)
            + "\",\"level\":\"" + escapeJson(cleanLvl)
            + "\",\"hold_ms\":" + Math.max(1000, Math.min(15000, holdMs)) + "}";
    }

    private static String clean(String s) {
        if (s == null) return "";
        return s.replaceAll("\\s+", " ").trim();
    }

    private static String escapeJson(String input) {
        if (input == null) return "";
        StringBuilder sb = new StringBuilder(input.length() + 16);
        for (int i = 0; i < input.length(); i++) {
            char c = input.charAt(i);
            switch (c) {
                case '"':
                    sb.append("\\\"");
                    break;
                case '\\':
                    sb.append("\\\\");
                    break;
                case '\n':
                    sb.append(' ');
                    break;
                case '\r':
                    break;
                default:
                    if (c >= 0x20) sb.append(c);
            }
        }
        return sb.toString();
    }
}
