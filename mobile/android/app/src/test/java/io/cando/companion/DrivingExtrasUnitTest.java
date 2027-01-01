package io.cando.companion;

import org.junit.Test;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

public class DrivingExtrasUnitTest {

    @Test
    public void navParser_googleMapsImperialTurnAndStreet() {
        assertTrue(NavNotificationParser.isNavigationPackage("com.google.android.apps.maps"));
        assertTrue(NavNotificationParser.isNavigationPackage("com.waze"));
        assertTrue(NavNotificationParser.isNavigationPackage("com.iternio.abrpapp"));
        assertFalse(NavNotificationParser.isNavigationPackage("com.spotify.music"));

        NavNotificationParser.ParsedNav nav = NavNotificationParser.parseNavigation(
            "400 ft",
            "Turn right onto Main St",
            "12 min · 5.4 mi"
        );
        assertNotNull(nav);
        assertEquals(NavNotificationParser.ICON_TURN_RIGHT, nav.icon);
        assertEquals(90, nav.directionDeg);
        assertEquals(122, nav.distanceMeters);
        assertTrue(nav.barGraph >= 1 && nav.barGraph <= 8);
        assertFalse(nav.cameraAlert);
        assertEquals("Main St", nav.street);
        assertTrue(nav.imperial);

        String json = NavNotificationParser.buildNavJson(42, nav);
        assertTrue(json.contains("\"op\":\"nav\""));
        assertTrue(json.contains("\"icon\":13"));
        assertTrue(json.contains("\"unit\":\"imperial\""));
        assertTrue(json.contains("\"street\":\"Main St\""));
    }

    @Test
    public void navParser_googleMapsCarNavExtenderEmpiricalCaptures() {
        // Empirical DHU capture 1: "Arrive 11:31 AM" in subText MUST NOT trigger ICON_DESTINATION (0x03)
        // and non-breaking space in "0\u00a0ft" MUST parse as 0m imperial.
        NavNotificationParser.ParsedNav headToward = NavNotificationParser.parseRichNavigation(
            "Head toward Calle Cataldo",
            "",
            "Arrive 11:31 AM",
            "toward Calle Cataldo",
            "0\u00a0ft",
            "0\u00a0ft",
            "toward Calle Cataldo",
            NavNotificationParser.ArrowHint.STRAIGHT
        );
        assertNotNull(headToward);
        assertEquals(NavNotificationParser.ICON_STRAIGHT, headToward.icon);
        assertEquals(0, headToward.directionDeg);
        assertEquals(0, headToward.distanceMeters);
        assertTrue(headToward.imperial);
        assertEquals("Calle Cataldo", headToward.street);

        // Empirical DHU capture 2: Exit 31 Valley Pkwy with full spoken title + clean CarNavExtender street
        NavNotificationParser.ParsedNav exitRight = NavNotificationParser.parseRichNavigation(
            "27mi · Use the right lane to take exit 31 for Valley Pkwy",
            "",
            "Arrive 12:22 PM",
            "Exit 31 Valley Pkwy",
            "27\u00a0mi",
            "27\u00a0mi",
            "Exit 31 Valley Pkwy",
            NavNotificationParser.ArrowHint.STRAIGHT
        );
        assertNotNull(exitRight);
        assertEquals(NavNotificationParser.ICON_OFFRAMP_RIGHT, exitRight.icon);
        assertEquals(45, exitRight.directionDeg);
        assertEquals(43452, exitRight.distanceMeters);
        assertTrue(exitRight.imperial);
        assertEquals("Exit 31 Valley Pkwy", exitRight.street);

        // Street name containing "right" ("Wright Ave") must NOT trigger a right turn
        NavNotificationParser.ParsedNav wrightAve = NavNotificationParser.parseRichNavigation(
            "0.4 mi · Continue onto Wright Ave",
            "",
            "Arrive 12:30 PM",
            "Wright Ave",
            "0.4\u00a0mi",
            "",
            "",
            NavNotificationParser.ArrowHint.STRAIGHT
        );
        assertNotNull(wrightAve);
        assertEquals(NavNotificationParser.ICON_STRAIGHT, wrightAve.icon);
        assertEquals("Wright Ave", wrightAve.street);

        // When text has no maneuver keyword, bitmap ArrowHint supplies the turn direction
        NavNotificationParser.ParsedNav iconFallback = NavNotificationParser.parseRichNavigation(
            "400 ft · Main St",
            "",
            "Arrive 12:31 PM",
            "Main St",
            "400\u00a0ft",
            "",
            "",
            NavNotificationParser.ArrowHint.LEFT
        );
        assertNotNull(iconFallback);
        assertEquals(NavNotificationParser.ICON_TURN_LEFT, iconFallback.icon);
        assertEquals(270, iconFallback.directionDeg);
        assertEquals("Main St", iconFallback.street);

        assertTrue(NavNotificationParser.isIdlePlaceholderText("Driving with Google Maps", ""));
        assertTrue(NavNotificationParser.isIdlePlaceholderText("Starting navigation…", ""));
        assertFalse(NavNotificationParser.isIdlePlaceholderText("Head toward Calle Cataldo", ""));
        assertFalse(NavNotificationParser.isIdlePlaceholderText("Rerouting", ""));
        assertFalse(NavNotificationParser.isIdlePlaceholderText("Searching for GPS…", ""));

        assertTrue(NavNotificationParser.isTransientStatusText("Rerouting", ""));
        assertTrue(NavNotificationParser.isTransientStatusText("Recalculating", ""));
        assertTrue(NavNotificationParser.isTransientStatusText("Searching for GPS…", ""));
        assertFalse(NavNotificationParser.isTransientStatusText("Driving with Google Maps", ""));
        assertFalse(NavNotificationParser.isTransientStatusText("Head toward Calle Cataldo", ""));
    }

    @Test
    public void navParser_realDeviceLogCaptures_parkingLotExitUturnAndUtf8Street() {
        // Real log capture: "Exit the parking lot toward Ynez Rd" must NOT trigger highway off-ramp 0x11
        NavNotificationParser.ParsedNav exitLot = NavNotificationParser.parseRichNavigation(
            "Exit the parking lot toward Ynez Rd",
            "",
            "Arrive 2:37 PM",
            "toward Ynez Rd",
            "0\u00a0ft",
            "toward Ynez Rd",
            "",
            NavNotificationParser.ArrowHint.STRAIGHT
        );
        assertNotNull(exitLot);
        assertEquals(NavNotificationParser.ICON_STRAIGHT, exitLot.icon);
        assertEquals(0, exitLot.directionDeg);
        assertEquals(0, exitLot.distanceMeters);
        assertTrue(exitLot.imperial);
        assertEquals("Ynez Rd", exitLot.street);

        // Real log capture: "Make a U-turn" with 50 ft non-breaking space
        NavNotificationParser.ParsedNav uturn = NavNotificationParser.parseRichNavigation(
            "50\u00a0ft · Make a U-turn",
            "",
            "Arrive 2:38 PM",
            "Make a U-turn",
            "50\u00a0ft",
            "50\u00a0ft",
            "Make a U-turn",
            NavNotificationParser.ArrowHint.UTURN_LEFT
        );
        assertNotNull(uturn);
        assertEquals(NavNotificationParser.ICON_UTURN_LEFT, uturn.icon);
        assertEquals(180, uturn.directionDeg);
        assertEquals(15, uturn.distanceMeters);
        assertTrue(uturn.imperial);

        // Real log capture: accented UTF-8 street name "Vía Cali" and countdown bars
        NavNotificationParser.ParsedNav viaCali = NavNotificationParser.parseRichNavigation(
            "150\u00a0ft · Turn left onto Vía Cali",
            "",
            "Arrive at 8:33 PM",
            "Vía Cali",
            "150\u00a0ft",
            "150\u00a0ft",
            "Vía Cali",
            NavNotificationParser.ArrowHint.LEFT
        );
        assertNotNull(viaCali);
        assertEquals(NavNotificationParser.ICON_TURN_LEFT, viaCali.icon);
        assertEquals(270, viaCali.directionDeg);
        assertEquals(46, viaCali.distanceMeters);
        assertEquals(2, viaCali.barGraph);
        assertEquals("Vía Cali", viaCali.street);
        assertTrue(viaCali.imperial);
        String viaJson = NavNotificationParser.buildNavJson(5001, viaCali);
        assertTrue(viaJson.contains("\"street\":\"Vía Cali\""));

        // Transient status "Rerouting..." must still be recognized
        assertTrue(NavNotificationParser.isTransientStatusText("Rerouting...", ""));
    }

    @Test
    public void navParser_arrowMaskClassifierGeometry() {
        // Straight up-arrow (matching empirical Google Maps LargeIcon silhouette)
        boolean[][] straight = new boolean[16][16];
        for (int y = 3; y <= 13; y++) { straight[y][7] = true; straight[y][8] = true; }
        for (int x = 5; x <= 10; x++) { straight[4][x] = true; straight[5][x] = true; }
        straight[3][6] = true; straight[3][9] = true;
        assertEquals(NavNotificationParser.ArrowHint.STRAIGHT, NavNotificationParser.classifyArrowMask16x16(straight));

        // 90-degree right turn (stem on lower left/center, arrowhead extending far right)
        boolean[][] right = new boolean[16][16];
        for (int y = 6; y <= 14; y++) { right[y][4] = true; right[y][5] = true; }
        for (int x = 4; x <= 13; x++) { right[5][x] = true; right[6][x] = true; }
        for (int y = 3; y <= 8; y++) { right[y][11] = true; right[y][12] = true; }
        assertEquals(NavNotificationParser.ArrowHint.RIGHT, NavNotificationParser.classifyArrowMask16x16(right));

        // 90-degree left turn (mirror)
        boolean[][] left = new boolean[16][16];
        for (int y = 6; y <= 14; y++) { left[y][10] = true; left[y][11] = true; }
        for (int x = 2; x <= 11; x++) { left[5][x] = true; left[6][x] = true; }
        for (int y = 3; y <= 8; y++) { left[y][3] = true; left[y][4] = true; }
        assertEquals(NavNotificationParser.ArrowHint.LEFT, NavNotificationParser.classifyArrowMask16x16(left));

        // U-turn (top arch + two separated legs in lower half)
        boolean[][] uturn = new boolean[16][16];
        for (int x = 3; x <= 12; x++) { uturn[2][x] = true; uturn[3][x] = true; }
        for (int y = 4; y <= 13; y++) { uturn[y][3] = true; uturn[y][4] = true; uturn[y][11] = true; uturn[y][12] = true; }
        uturn[11][2] = true; uturn[11][5] = true;
        assertEquals(NavNotificationParser.ArrowHint.UTURN_LEFT, NavNotificationParser.classifyArrowMask16x16(uturn));
    }

    @Test
    public void navParser_roundaboutOfframpWazeCameraAndClear() {
        NavNotificationParser.ParsedNav rb = NavNotificationParser.parseNavigation(
            "150 m",
            "At the roundabout, take the 2nd exit onto Oak Ave",
            ""
        );
        assertNotNull(rb);
        assertEquals(NavNotificationParser.ICON_ROUNDABOUT_2, rb.icon);
        assertEquals(150, rb.distanceMeters);
        assertEquals(4, rb.barGraph);

        NavNotificationParser.ParsedNav waze = NavNotificationParser.parseNavigation(
            "0.5 mi",
            "Speed camera ahead · Keep left toward I-15 N",
            ""
        );
        assertNotNull(waze);
        assertEquals(NavNotificationParser.ICON_FORK_LEFT, waze.icon);
        assertEquals(805, waze.distanceMeters);
        assertEquals(0x0F, waze.barGraph);
        assertTrue(waze.cameraAlert);

        assertEquals("{\"op\":\"nav\",\"id\":9,\"action\":\"clear\"}", NavNotificationParser.buildNavClearJson(9));
    }

    @Test
    public void navParser_mediaPopupTruncatesTo50Chars() {
        String shortPopup = NavNotificationParser.formatMediaPopupText("Midnight City", "M83");
        assertEquals("♪ Midnight City - M83", shortPopup);

        String longPopup = NavNotificationParser.formatMediaPopupText(
            "Very Long Track Name That Exceeds The Fifty Character Cluster Limit",
            "Artist Name"
        );
        assertNotNull(longPopup);
        assertTrue(longPopup.length() <= NavNotificationParser.MAX_POPUP_CHARS);

        String notifyJson = NavNotificationParser.buildNotifyJson(12, shortPopup, "raw", 4000);
        assertTrue(notifyJson.contains("\"op\":\"notify\""));
        assertTrue(notifyJson.contains("\"level\":\"raw\""));
        assertTrue(notifyJson.contains("\"hold_ms\":4000"));
    }

    @Test
    public void quickActionResolver_androidAutoComfortWarmersAndBmsSync() {
        QuickActionResolver.ResolvedCommand onCmd = QuickActionResolver.resolve(
            QuickActionResolver.ACTION_COMFORT_WARMERS,
            QuickActionResolver.DOOR_LOCKED,
            false,
            false,
            false,
            22.0,
            false,
            false,
            false,
            15
        );
        assertNotNull(onCmd);
        assertEquals("comfort_profile_seats_wheel", onCmd.entity);
        assertEquals("Driver Seat Level 2 + Heated Wheel On", onCmd.command);

        QuickActionResolver.ResolvedCommand offCmd = QuickActionResolver.resolve(
            QuickActionResolver.ACTION_COMFORT_WARMERS,
            QuickActionResolver.DOOR_LOCKED,
            false,
            false,
            true,
            22.0,
            false,
            false,
            false,
            15
        );
        assertNotNull(offCmd);
        assertEquals("All Warmers Off", offCmd.command);

        String syncJson = QuickActionResolver.buildStateSyncJson(7);
        assertTrue(syncJson.contains("bms_hv_power_kw"));
        assertTrue(syncJson.contains("bms_temp_min_c"));
        assertTrue(syncJson.contains("bms_temp_max_c"));
    }

    @Test
    public void abrpNativeUploader_formatsDrivingAndDcfcAndDetectsParkedIdle() {
        java.util.Map<String, String> driving = new java.util.HashMap<>();
        driving.put("bms_display_soc", "74.5 %");
        driving.put("bms_hv_power_kw", "19.25 kW");
        driving.put("bms_temp_min_c", "22");
        driving.put("bms_temp_max_c", "26");
        driving.put("cluster_vehicle_speed", "96 km/h");
        driving.put("vehicle_gear_state", "D");

        assertTrue(AbrpNativeUploader.isVehicleActiveForAbrp(driving));
        AbrpNativeUploader.GpsFix gps = new AbrpNativeUploader.GpsFix(33.749123, -117.023456, 482.4, 91.2, 95.0);
        String tlm = AbrpNativeUploader.buildAbrpTlmJson(driving, 1700000100L, gps);
        assertNotNull(tlm);
        assertTrue(tlm.contains("\"soc\":74.5"));
        assertTrue(tlm.contains("\"power\":19.25"));
        assertTrue(tlm.contains("\"batt_temp\":24.0"));
        assertTrue(tlm.contains("\"is_parked\":0"));
        assertTrue(tlm.contains("\"lat\":33.749123"));
        assertTrue(tlm.contains("\"lon\":-117.023456"));
        assertTrue(tlm.contains("\"elevation\":482"));
        assertTrue(tlm.contains("\"heading\":91"));

        // GPS speed fallback when CAN speed is absent
        java.util.Map<String, String> noSpeed = new java.util.HashMap<>();
        noSpeed.put("bms_display_soc", "55%");
        String gpsSpeedTlm = AbrpNativeUploader.buildAbrpTlmJson(noSpeed, 1700000150L, gps);
        assertNotNull(gpsSpeedTlm);
        assertTrue(gpsSpeedTlm.contains("\"speed\":95.0"));

        // Error body parser extracts Iternio errortext
        assertEquals(
            "Unauthorized Key",
            AbrpNativeUploader.extractErrorText("{\"status\": \"error\", \"errortext\": \"Unauthorized Key\"}")
        );

        java.util.Map<String, String> parked = new java.util.HashMap<>();
        parked.put("bms_display_soc", "80%");
        parked.put("bms_hv_power_kw", "0.10 kW");
        parked.put("cluster_vehicle_speed", "0 km/h");
        parked.put("vehicle_gear_state", "P");
        parked.put("cond_charging", "Not Charging / Disconnected");
        assertFalse(AbrpNativeUploader.isVehicleActiveForAbrp(parked));
    }
}
