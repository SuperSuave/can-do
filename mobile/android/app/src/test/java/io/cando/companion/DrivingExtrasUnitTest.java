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

        String json = NavNotificationParser.buildNavJson(42, nav);
        assertTrue(json.contains("\"op\":\"nav\""));
        assertTrue(json.contains("\"icon\":13"));
        assertTrue(json.contains("\"street\":\"Main St\""));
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
        String tlm = AbrpNativeUploader.buildAbrpTlmJson(driving, 1700000100L);
        assertNotNull(tlm);
        assertTrue(tlm.contains("\"soc\":74.5"));
        assertTrue(tlm.contains("\"power\":19.25"));
        assertTrue(tlm.contains("\"batt_temp\":24.0"));
        assertTrue(tlm.contains("\"is_parked\":0"));

        java.util.Map<String, String> parked = new java.util.HashMap<>();
        parked.put("bms_display_soc", "80%");
        parked.put("bms_hv_power_kw", "0.10 kW");
        parked.put("cluster_vehicle_speed", "0 km/h");
        parked.put("vehicle_gear_state", "P");
        parked.put("cond_charging", "Not Charging / Disconnected");
        assertFalse(AbrpNativeUploader.isVehicleActiveForAbrp(parked));
    }
}
