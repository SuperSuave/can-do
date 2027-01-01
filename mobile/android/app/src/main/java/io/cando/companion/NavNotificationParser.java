package io.cando.companion;

import java.util.Arrays;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Pure-Java parser translating Android navigation & media notifications (primarily Google Maps
 * on phone or Android Auto via CarNavExtender / ProgressStyle) into compact BLE GATT JSON
 * payloads for CAN Do's hud_nav.c (op="nav") and track_popup.c (op="notify").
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

    public static final String GOOGLE_MAPS_PACKAGE = "com.google.android.apps.maps";

    private static final Set<String> NAV_PACKAGES = new HashSet<>(Arrays.asList(
        GOOGLE_MAPS_PACKAGE,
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

    // Strip leading distance prefix such as "27mi · " or "400 ft · " or "0.3 mi - "
    private static final Pattern LEADING_DIST_PREFIX = Pattern.compile(
        "^\\d+(?:\\.\\d+)?\\s*(?:mi|miles|ft|feet|yd|yds|yards|km|kilometers|m|meters)\\s*(?:[·•\\-|:,]|\\s+)\\s*",
        Pattern.CASE_INSENSITIVE
    );

    // Word-boundary maneuver regexes so street names like "Wright Ave" or "Albright Rd" never false-match
    private static final Pattern RE_UTURN = Pattern.compile("\\b(?:u[- ]?turn|make a u[- ]?turn)\\b");
    private static final Pattern RE_ROUNDABOUT = Pattern.compile("\\b(?:roundabout|rotary|traffic circle)\\b");
    private static final Pattern RE_EXIT = Pattern.compile("\\b(?:exit|off[- ]?ramp|ramp)\\b");
    private static final Pattern RE_NON_HIGHWAY_EXIT = Pattern.compile(
        "\\bexit\\s+(?:the\\s+)?(?:parking(?:\\s+(?:lot|garage|structure|area))?|garage|driveway|alley|lot|roundabout|traffic\\s+circle|rotary)\\b"
    );
    private static final Pattern RE_KEEP_LEFT = Pattern.compile("\\b(?:keep|stay|fork|merge)\\s+left\\b");
    private static final Pattern RE_KEEP_RIGHT = Pattern.compile("\\b(?:keep|stay|fork|merge)\\s+right\\b");
    private static final Pattern RE_SHARP_LEFT = Pattern.compile("\\bsharp\\s+left\\b");
    private static final Pattern RE_SHARP_RIGHT = Pattern.compile("\\bsharp\\s+right\\b");
    private static final Pattern RE_SLIGHT_LEFT = Pattern.compile("\\b(?:slight|bear)\\s+left\\b");
    private static final Pattern RE_SLIGHT_RIGHT = Pattern.compile("\\b(?:slight|bear)\\s+right\\b");
    private static final Pattern RE_TURN_LEFT = Pattern.compile("\\b(?:turn\\s+left|left\\s+turn|left\\s+lane|left\\s+onto|left\\s+at|left\\s+toward)\\b");
    private static final Pattern RE_TURN_RIGHT = Pattern.compile("\\b(?:turn\\s+right|right\\s+turn|right\\s+lane|right\\s+onto|right\\s+at|right\\s+toward)\\b");
    private static final Pattern RE_WORD_LEFT = Pattern.compile("\\bleft\\b");
    private static final Pattern RE_WORD_RIGHT = Pattern.compile("\\bright\\b");
    private static final Pattern RE_STRAIGHT = Pattern.compile("\\b(?:continue|head|go\\s+straight|proceed|straight)\\b");
    private static final Pattern RE_DESTINATION = Pattern.compile(
        "\\b(?:you have arrived|arrived at|reached your destination|destination (?:is|ahead|will be))\\b"
    );

    private NavNotificationParser() {
    }

    /**
     * Geometric hint extracted from a 16x16 monochrome turn-arrow bitmap (LargeIcon / CarNavExtender).
     */
    public enum ArrowHint {
        NONE,
        STRAIGHT,
        LEFT,
        RIGHT,
        SLIGHT_LEFT,
        SLIGHT_RIGHT,
        UTURN_LEFT,
        UTURN_RIGHT
    }

    public static final class DistanceResult {
        public final int meters;
        public final boolean imperial;

        public DistanceResult(int meters, boolean imperial) {
            this.meters = meters;
            this.imperial = imperial;
        }
    }

    public static final class ParsedNav {
        public final int icon;
        public final int directionDeg;
        public final int distanceMeters;
        public final int barGraph;
        public final boolean cameraAlert;
        public final String street;
        public final boolean imperial;

        public ParsedNav(
            int icon,
            int directionDeg,
            int distanceMeters,
            int barGraph,
            boolean cameraAlert,
            String street
        ) {
            this(icon, directionDeg, distanceMeters, barGraph, cameraAlert, street, false);
        }

        public ParsedNav(
            int icon,
            int directionDeg,
            int distanceMeters,
            int barGraph,
            boolean cameraAlert,
            String street,
            boolean imperial
        ) {
            this.icon = icon;
            this.directionDeg = directionDeg;
            this.distanceMeters = distanceMeters;
            this.barGraph = barGraph;
            this.cameraAlert = cameraAlert;
            this.street = street;
            this.imperial = imperial;
        }

        public String signature() {
            return icon + "|" + directionDeg + "|" + distanceMeters + "|" + barGraph
                + "|" + imperial + "|" + cameraAlert + "|" + street;
        }
    }

    public static boolean isNavigationPackage(String packageName) {
        return packageName != null && NAV_PACKAGES.contains(packageName);
    }

    public static boolean isTransientStatusText(String title, String text) {
        String t = clean(title).toLowerCase(Locale.US);
        return t.startsWith("rerouting")
            || t.startsWith("recalculating")
            || t.startsWith("searching for gps");
    }

    public static boolean isIdlePlaceholderText(String title, String text) {
        String t = clean(title).toLowerCase(Locale.US);
        String tx = clean(text).toLowerCase(Locale.US);
        if (t.isEmpty() && tx.isEmpty()) return true;
        return t.startsWith("starting navigation")
            || t.startsWith("driving with google maps")
            || t.equals("google maps")
            || t.equals("navigation");
    }

    /**
     * Backwards-compatible 3-field entrypoint (used by unit tests & non-CarNavExtender notifications).
     */
    public static ParsedNav parseNavigation(String title, String text, String subText) {
        return parseRichNavigation(title, text, subText, "", "", "", "", ArrowHint.NONE);
    }

    /**
     * Full parser supporting Google Maps Android Auto CarNavExtender (`android.car.EXTENSIONS`),
     * Android 16 ProgressStyle / OngoingActivity extras, and monochrome arrow-bitmap fallback.
     *
     * Note: `subText` (e.g., "Arrive 11:31 AM" / "12 min · 5.4 mi") is deliberately excluded from
     * turn-distance and maneuver-keyword matching so ETA text never triggers ICON_DESTINATION or
     * leaks total trip distance as the next-turn distance.
     */
    public static ParsedNav parseRichNavigation(
        String topTitle,
        String topText,
        String topSubText,
        String carTitle,
        String carText,
        String ongoingPrimary,
        String ongoingSecondary,
        ArrowHint arrowHint
    ) {
        String sTopTitle = clean(topTitle);
        String sTopText = clean(topText);
        String sCarTitle = clean(carTitle);
        String sCarText = clean(carText);
        String sOngoingPri = clean(ongoingPrimary);
        String sOngoingSec = clean(ongoingSecondary);

        if (sTopTitle.isEmpty() && sTopText.isEmpty() && sCarTitle.isEmpty() && sCarText.isEmpty()
            && sOngoingPri.isEmpty() && sOngoingSec.isEmpty()) {
            return null;
        }

        // 1. Parse next-turn distance (priority: CarNavExtender text -> ongoingPrimary -> topTitle -> topText)
        DistanceResult distRes = parseDistanceWithUnit(sCarText);
        if (distRes == null) distRes = parseDistanceWithUnit(sOngoingPri);
        if (distRes == null) distRes = parseDistanceWithUnit(sTopTitle);
        if (distRes == null) distRes = parseDistanceWithUnit(sTopText);
        int distMeters = distRes != null ? distRes.meters : 0xFFFF;
        boolean imperial = distRes != null && distRes.imperial;
        int bars = computeCountdownBars(distMeters);

        // 2. Build maneuver-instruction text WITHOUT subText (ETA) and WITHOUT leading "27mi · " distance
        String strippedTopTitle = LEADING_DIST_PREFIX.matcher(sTopTitle).replaceFirst("").trim();
        String maneuverSource = (strippedTopTitle + " " + sTopText).trim();
        if (maneuverSource.isEmpty()) {
            maneuverSource = sCarTitle;
        }
        String lowerFull = maneuverSource.toLowerCase(Locale.US);
        // Strip road-name suffixes ("onto Wright Ave", "toward Brighton Rd") before bare left/right matching
        String maneuverClause = stripRoadNameSuffix(lowerFull);

        boolean cameraAlert = lowerFull.contains("speed camera")
            || lowerFull.contains("red light camera")
            || lowerFull.contains("police")
            || lowerFull.contains("radar");

        int icon = ICON_STRAIGHT;
        int dirDeg = 0;
        boolean matchedExplicit = true;

        if (RE_UTURN.matcher(lowerFull).find()) {
            icon = RE_WORD_RIGHT.matcher(maneuverClause).find() ? ICON_UTURN_RIGHT : ICON_UTURN_LEFT;
            dirDeg = 180;
        } else if (RE_ROUNDABOUT.matcher(lowerFull).find()) {
            if (lowerFull.contains("4th") || lowerFull.contains("fourth")) {
                icon = ICON_ROUNDABOUT_4;
                dirDeg = 0;
            } else if (lowerFull.contains("3rd") || lowerFull.contains("third")) {
                icon = ICON_ROUNDABOUT_3;
                dirDeg = 270;
            } else if (lowerFull.contains("2nd") || lowerFull.contains("second")) {
                icon = ICON_ROUNDABOUT_2;
                dirDeg = 180;
            } else {
                icon = ICON_ROUNDABOUT_1;
                dirDeg = 90;
            }
        } else if (isHighwayExit(maneuverClause) || isHighwayExit(sCarTitle.toLowerCase(Locale.US))) {
            if (RE_WORD_LEFT.matcher(maneuverClause).find()) {
                icon = ICON_OFFRAMP_LEFT;
                dirDeg = 315;
            } else {
                icon = ICON_OFFRAMP_RIGHT;
                dirDeg = 45;
            }
        } else if (RE_KEEP_LEFT.matcher(lowerFull).find()) {
            icon = ICON_FORK_LEFT;
            dirDeg = 330;
        } else if (RE_KEEP_RIGHT.matcher(lowerFull).find()) {
            icon = ICON_FORK_RIGHT;
            dirDeg = 30;
        } else if (RE_SHARP_LEFT.matcher(lowerFull).find()) {
            icon = ICON_SHARP_LEFT;
            dirDeg = 225;
        } else if (RE_SHARP_RIGHT.matcher(lowerFull).find()) {
            icon = ICON_SHARP_RIGHT;
            dirDeg = 135;
        } else if (RE_SLIGHT_LEFT.matcher(lowerFull).find()) {
            icon = ICON_SLIGHT_LEFT;
            dirDeg = 315;
        } else if (RE_SLIGHT_RIGHT.matcher(lowerFull).find()) {
            icon = ICON_SLIGHT_RIGHT;
            dirDeg = 45;
        } else if (RE_DESTINATION.matcher(lowerFull).find()) {
            icon = ICON_DESTINATION;
            dirDeg = 0;
        } else if (RE_TURN_LEFT.matcher(lowerFull).find() || RE_WORD_LEFT.matcher(maneuverClause).find()) {
            icon = ICON_TURN_LEFT;
            dirDeg = 270;
        } else if (RE_TURN_RIGHT.matcher(lowerFull).find() || RE_WORD_RIGHT.matcher(maneuverClause).find()) {
            icon = ICON_TURN_RIGHT;
            dirDeg = 90;
        } else if (RE_STRAIGHT.matcher(maneuverClause).find()) {
            icon = ICON_STRAIGHT;
            dirDeg = 0;
        } else {
            matchedExplicit = false;
        }

        // 3. Fallback to geometric arrow-bitmap classification when text didn't explicitly state the maneuver
        if (!matchedExplicit && arrowHint != null && arrowHint != ArrowHint.NONE) {
            switch (arrowHint) {
                case LEFT:
                    icon = ICON_TURN_LEFT;
                    dirDeg = 270;
                    break;
                case RIGHT:
                    icon = ICON_TURN_RIGHT;
                    dirDeg = 90;
                    break;
                case SLIGHT_LEFT:
                    icon = ICON_SLIGHT_LEFT;
                    dirDeg = 315;
                    break;
                case SLIGHT_RIGHT:
                    icon = ICON_SLIGHT_RIGHT;
                    dirDeg = 45;
                    break;
                case UTURN_LEFT:
                    icon = ICON_UTURN_LEFT;
                    dirDeg = 180;
                    break;
                case UTURN_RIGHT:
                    icon = ICON_UTURN_RIGHT;
                    dirDeg = 180;
                    break;
                case STRAIGHT:
                default:
                    icon = ICON_STRAIGHT;
                    dirDeg = 0;
                    break;
            }
        }

        // 4. Clean HUD street/exit name (prefer CarNavExtender title over verbose topTitle)
        String street = chooseCleanStreetName(sCarTitle, sOngoingSec, strippedTopTitle, sTopText);
        return new ParsedNav(icon, dirDeg, distMeters, bars, cameraAlert, street, imperial);
    }

    /**
     * Classifies a normalized 16x16 monochrome foreground mask (from Google Maps LargeIcon /
     * CarNavExtender android.largeIcon) into a coarse ArrowHint.
     *
     * Operates purely on a 16x16 boolean grid so it is unit-testable in pure JVM JUnit tests
     * and invariant to icon resolution (126px / 168px / 256px) and dark/light themes.
     */
    public static ArrowHint classifyArrowMask16x16(boolean[][] mask) {
        if (mask == null || mask.length != 16) return ArrowHint.NONE;
        int totalFg = 0;
        int leftMass = 0;
        int rightMass = 0;
        int topLeft = 0;
        int topRight = 0;
        int botLeft = 0;
        int botRight = 0;
        int botMid = 0;
        int topCenter = 0;
        int botSumX = 0;
        int botCount = 0;
        int topSumX = 0;
        int topCount = 0;

        for (int y = 0; y < 16; y++) {
            if (mask[y] == null || mask[y].length != 16) return ArrowHint.NONE;
            for (int x = 0; x < 16; x++) {
                if (!mask[y][x]) continue;
                totalFg++;
                if (x < 7) leftMass++;
                else if (x > 8) rightMass++;

                if (y < 8) {
                    topSumX += x;
                    topCount++;
                    if (x < 7) topLeft++;
                    else if (x > 8) topRight++;
                    else topCenter++;
                } else {
                    botSumX += x;
                    botCount++;
                    if (x < 6) botLeft++;
                    else if (x > 9) botRight++;
                    else botMid++;
                }
            }
        }

        if (totalFg < 12 || totalFg > 190 || topCount == 0 || botCount == 0) {
            return ArrowHint.NONE;
        }

        // U-turn signature: arch across the top + two separated legs in the lower half
        if (botLeft >= 4 && botRight >= 4 && botMid <= 4 && topCenter >= 2) {
            return (botLeft > botRight) ? ArrowHint.UTURN_LEFT : ArrowHint.UTURN_RIGHT;
        }

        double topCx = (double) topSumX / topCount;
        double botCx = (double) botSumX / botCount;
        double dx = topCx - botCx;
        double topAsym = (double) Math.abs(topLeft - topRight) / Math.max(1, topLeft + topRight);

        // Straight up-arrow: top half symmetric and aligned over the bottom stem
        if (Math.abs(dx) < 0.9 && topAsym < 0.25) {
            return ArrowHint.STRAIGHT;
        }

        // Right-pointing turns: upper arrowhead shifted right relative to the lower stem
        // (note: a 90-degree right turn's stem sits on the left half, so overall leftMass can exceed rightMass)
        if (dx >= 0.9 || (dx >= 0.4 && topRight >= topLeft + 4)) {
            return (dx >= 2.2 || (topRight > topLeft * 2.0 && botCx < 7.0))
                ? ArrowHint.RIGHT
                : ArrowHint.SLIGHT_RIGHT;
        }

        // Left-pointing turns: upper arrowhead shifted left relative to the lower stem
        if (dx <= -0.9 || (dx <= -0.4 && topLeft >= topRight + 4)) {
            return (dx <= -2.2 || (topLeft > topRight * 2.0 && botCx > 8.0))
                ? ArrowHint.LEFT
                : ArrowHint.SLIGHT_LEFT;
        }

        return ArrowHint.STRAIGHT;
    }

    public static int parseDistanceMeters(String text) {
        DistanceResult res = parseDistanceWithUnit(text);
        return res != null ? res.meters : 0xFFFF;
    }

    public static DistanceResult parseDistanceWithUnit(String text) {
        String cleaned = clean(text);
        if (cleaned.isEmpty()) {
            return null;
        }
        Matcher m = DIST_PATTERN.matcher(cleaned);
        if (!m.find()) {
            return null;
        }
        try {
            double value = Double.parseDouble(m.group(1));
            String unit = m.group(2).toLowerCase(Locale.US);
            double meters;
            boolean imperial;
            if (unit.startsWith("mi")) {
                meters = value * 1609.344;
                imperial = true;
            } else if (unit.startsWith("ft") || unit.startsWith("feet")) {
                meters = value * 0.3048;
                imperial = true;
            } else if (unit.startsWith("yd") || unit.startsWith("yard")) {
                meters = value * 0.9144;
                imperial = true;
            } else if (unit.startsWith("km") || unit.startsWith("kilo")) {
                meters = value * 1000.0;
                imperial = false;
            } else {
                meters = value;
                imperial = false;
            }
            long rounded = Math.round(meters);
            if (rounded < 0) rounded = 0;
            if (rounded > 65534) rounded = 65534;
            return new DistanceResult((int) rounded, imperial);
        } catch (NumberFormatException ignored) {
            return null;
        }
    }

    public static int computeCountdownBars(int distanceMeters) {
        if (distanceMeters < 0 || distanceMeters == 0xFFFF || distanceMeters > 300) {
            return 0x0F; // Inactive / >300m matching hud_nav.c
        }
        int bar = (int) Math.ceil((distanceMeters / 300.0) * 8.0);
        return Math.max(1, Math.min(8, bar));
    }

    private static String stripRoadNameSuffix(String lower) {
        if (lower == null || lower.isEmpty()) return "";
        // Remove road names after "onto ", "on ", "toward ", "towards ", "for " so street names
        // like "Wright Ave" or "Left Fork Rd" cannot trigger bare direction keywords.
        int cut = -1;
        String[] markers = new String[] { " onto ", " toward ", " towards ", " for ", " on " };
        for (String marker : markers) {
            int idx = lower.indexOf(marker);
            if (idx >= 0 && (cut < 0 || idx < cut)) {
                cut = idx;
            }
        }
        return cut >= 0 ? lower.substring(0, cut).trim() : lower;
    }

    private static boolean isHighwayExit(String lower) {
        if (lower == null || lower.isEmpty()) return false;
        String stripped = RE_NON_HIGHWAY_EXIT.matcher(lower).replaceAll(" ");
        return RE_EXIT.matcher(stripped).find();
    }

    private static String chooseCleanStreetName(
        String carTitle,
        String ongoingSecondary,
        String strippedTopTitle,
        String topText
    ) {
        String preferred = !carTitle.isEmpty() ? carTitle : ongoingSecondary;
        if (!preferred.isEmpty()) {
            String cleaned = preferred.replaceFirst("(?i)^(?:head\\s+)?(?:toward|towards|onto|on)\\s+", "").trim();
            if (cleaned.isEmpty()) cleaned = preferred;
            return truncateStreet(cleaned);
        }
        return extractStreetName(strippedTopTitle, topText);
    }

    public static String extractStreetName(String title, String text) {
        String candidate = !text.isEmpty() ? text : title;
        // Strip leading distance + maneuver phrases like "Turn right onto " / "In 400 ft, turn left onto "
        String cleaned = LEADING_DIST_PREFIX.matcher(candidate).replaceFirst("").trim();
        cleaned = cleaned.replaceFirst(
            "(?i)^(?:in\\s+\\d+(?:\\.\\d+)?\\s*(?:mi|miles|ft|feet|yd|km|m)\\s*,?\\s*)?(?:use\\s+the\\s+\\w+\\s+lane\\s+to\\s+)?(?:turn\\s+\\w+|slight\\s+\\w+|sharp\\s+\\w+|keep\\s+\\w+|continue|head(?:\\s+\\w+)?|take\\s+exit\\s*\\w*)\\s+(?:onto|on|toward|towards|for)\\s+",
            ""
        ).trim();
        if (cleaned.isEmpty()) {
            cleaned = candidate;
        }
        return truncateStreet(cleaned);
    }

    private static String truncateStreet(String s) {
        if (s.length() > MAX_STREET_CHARS) {
            return s.substring(0, MAX_STREET_CHARS - 1).trim() + "…";
        }
        return s;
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
            + ",\"unit\":\"" + (nav.imperial ? "imperial" : "metric") + "\""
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

    /**
     * Normalizes all whitespace including Unicode non-breaking spaces (\u00A0, \u202F, \u2009)
     * that Google Maps uses between distances and units (e.g., "27\u00A0mi", "0\u00A0ft").
     */
    private static String clean(String s) {
        if (s == null) return "";
        return s.replace('\u00A0', ' ')
            .replace('\u202F', ' ')
            .replace('\u2009', ' ')
            .replaceAll("\\s+", " ")
            .trim();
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
