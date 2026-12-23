package io.cando.companion;

import org.junit.Test;

import java.util.HashMap;
import java.util.Map;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

public class BackgroundMonitorUnitTest {

    @Test
    public void chargingSnapshot_parsesActiveDcChargingAndNotificationText() {
        Map<String, String> states = new HashMap<>();
        states.put("cond_charging", "Charging In Progress");
        states.put("ev_charge_type_active", "DC Fast Charging");
        states.put("ev_charging_power", "120.5 kW");
        states.put("bms_display_soc", "64%");
        states.put("remaining_charge_time_dc", "Under 30 Minutes");

        BackgroundMonitor.ChargingSnapshot snapshot = BackgroundMonitor.buildChargingSnapshot(states);
        assertTrue(snapshot.charging);
        assertEquals("dc", snapshot.chargeType);
        assertEquals(64.0, snapshot.socPercent, 0.001);
        assertEquals(120.5, snapshot.powerKw, 0.001);
        assertEquals(Integer.valueOf(30), snapshot.minutesRemaining);
        assertEquals("Charging \u00b7 64%", BackgroundMonitor.buildChargingTitle(snapshot));
        assertEquals(
            "Ioniq 5 \u00b7 +120.5 kW \u00b7 30 min left",
            BackgroundMonitor.buildChargingBody(snapshot, "Ioniq 5")
        );
    }

    @Test
    public void chargingSnapshot_detectsStopAndBuildsCompleteBody() {
        Map<String, String> active = new HashMap<>();
        active.put("cond_charging", "Charging In Progress");
        active.put("bms_display_soc", "80%");
        assertTrue(BackgroundMonitor.buildChargingSnapshot(active).charging);

        Map<String, String> stopped = new HashMap<>();
        stopped.put("cond_charging", "Not Charging / Disconnected");
        stopped.put("bms_display_soc", "81%");
        BackgroundMonitor.ChargingSnapshot snapshot = BackgroundMonitor.buildChargingSnapshot(stopped);
        assertFalse(snapshot.charging);
        assertNull(snapshot.powerKw);
        assertNull(snapshot.minutesRemaining);
        assertEquals("Ioniq 5 is at 81%", BackgroundMonitor.buildChargingCompleteBody(stopped, "Ioniq 5"));
        assertEquals("Your car is at 81%", BackgroundMonitor.buildChargingCompleteBody(stopped, " "));
        Map<String, String> stoppedNoSoc = new HashMap<>();
        stoppedNoSoc.put("cond_charging", "Not Charging");
        assertEquals("Your car finished charging", BackgroundMonitor.buildChargingCompleteBody(stoppedNoSoc, " "));
    }

    @Test
    public void chargingSnapshot_fallsBackToPowerAndFormatsDuration() {
        Map<String, String> states = new HashMap<>();
        states.put("ev_charging_power", "11.2");
        BackgroundMonitor.ChargingSnapshot snapshot = BackgroundMonitor.buildChargingSnapshot(states);
        assertTrue(snapshot.charging);
        assertEquals("11.2", String.format(java.util.Locale.US, "%.1f", snapshot.powerKw));
        assertEquals("1 hr 5 min", BackgroundMonitor.formatChargingDuration(65));
        assertEquals("2 hr", BackgroundMonitor.formatChargingDuration(120));
        assertEquals("45 min", BackgroundMonitor.formatChargingDuration(45));
    }

    @Test
    public void parkTracker_holdsPushUntilCarSettlesAndFiresOnRePark() {
        BackgroundMonitor.ParkTrackerResult result = BackgroundMonitor.updateParkTracker("D", false, "P", false);
        assertEquals("P", result.lastGear);
        assertTrue(result.pending);
        assertFalse(result.shouldPush);

        result = BackgroundMonitor.updateParkTracker(result.lastGear, result.pending, "P", true);
        assertTrue(result.shouldPush);
        assertFalse(result.pending);

        result = BackgroundMonitor.updateParkTracker(result.lastGear, result.pending, "P", true);
        assertFalse(result.shouldPush);

        result = BackgroundMonitor.updateParkTracker(result.lastGear, result.pending, "N", true);
        assertFalse(result.shouldPush);
        result = BackgroundMonitor.updateParkTracker(result.lastGear, result.pending, "P", true);
        assertTrue(result.shouldPush);

        result = BackgroundMonitor.updateParkTracker(null, false, "P", true);
        assertFalse(result.shouldPush);
    }

    @Test
    public void parkTracker_parsesGearAndSpeedAliases() {
        assertEquals("P", BackgroundMonitor.parseGear("Park"));
        assertEquals("D", BackgroundMonitor.parseGear("Drive"));
        assertEquals("R", BackgroundMonitor.parseGear("Reverse"));
        assertEquals("N", BackgroundMonitor.parseGear("Neutral"));
        assertNull(BackgroundMonitor.parseGear("Unknown"));
        assertEquals(0.0, BackgroundMonitor.parseSpeedKph("Vehicle Stopped (0 kph)"), 0.001);
        assertEquals(16.09344, BackgroundMonitor.parseSpeedKph("10 mph"), 0.001);
        assertTrue(BackgroundMonitor.isParked("P", 0.0));
        assertFalse(BackgroundMonitor.isParked("P", 2.0));
        assertFalse(BackgroundMonitor.isParked("D", 0.0));
    }

    @Test
    public void locationJson_matchesBleLocationCommand() {
        String json = BackgroundMonitor.buildLocationJson(9001, 37.1234567, -122.9876543, 12.6, true, 1700000000123L);
        assertNotNull(json);
        assertEquals(
            "{\"op\":\"location\",\"id\":9001,\"lat\":37.123457,\"lon\":-122.987654,\"timestamp\":1700000000123,\"accuracy\":13}",
            json
        );
        String noAccuracy = BackgroundMonitor.buildLocationJson(9002, 1.0, 2.0, -1.0, false, 1000L);
        assertEquals("{\"op\":\"location\",\"id\":9002,\"lat\":1.000000,\"lon\":2.000000,\"timestamp\":1000}", noAccuracy);
        assertNull(BackgroundMonitor.buildLocationJson(1, 999.0, 0.0, 5.0, true, 1000L));
    }

    @Test
    public void chargingStatePresence_ignoresMissingOrEmptyChargingEntities() {
        assertFalse(BackgroundMonitor.hasChargingState(null));
        Map<String, String> empty = new HashMap<>();
        assertFalse(BackgroundMonitor.hasChargingState(empty));
        Map<String, String> socOnly = new HashMap<>();
        socOnly.put("bms_display_soc", "80%");
        assertFalse(BackgroundMonitor.hasChargingState(socOnly));
        Map<String, String> placeholder = new HashMap<>();
        placeholder.put("cond_charging", "Unknown");
        placeholder.put("ev_charge_type_active", "--");
        assertFalse(BackgroundMonitor.hasChargingState(placeholder));
        Map<String, String> notCharging = new HashMap<>();
        notCharging.put("cond_charging", "Not Charging / Disconnected");
        assertTrue(BackgroundMonitor.hasChargingState(notCharging));
        Map<String, String> powerOnly = new HashMap<>();
        powerOnly.put("ev_charging_power", "11.2 kW");
        assertTrue(BackgroundMonitor.hasChargingState(powerOnly));
    }

    @Test
    public void restLocationJson_omitsOpAndIdForLanAndMqtt() {
        String json = BackgroundMonitor.buildLocationRestJson(37.1234567, -122.9876543, 12.6, true, 1700000000123L);
        assertEquals(
            "{\"lat\":37.123457,\"lon\":-122.987654,\"timestamp\":1700000000123,\"accuracy\":13}",
            json
        );
        String noAccuracy = BackgroundMonitor.buildLocationRestJson(1.0, 2.0, -1.0, false, 1000L);
        assertEquals("{\"lat\":1.000000,\"lon\":2.000000,\"timestamp\":1000}", noAccuracy);
        assertNull(BackgroundMonitor.buildLocationRestJson(0.0, 181.0, 5.0, true, 1000L));
    }

    @Test
    public void lanBaseUrl_normalizesSchemePortAndTrailingSlashes() {
        assertEquals("http://192.168.1.50", BackgroundMonitor.normalizeLanBaseUrl("192.168.1.50"));
        assertEquals("http://192.168.1.50", BackgroundMonitor.normalizeLanBaseUrl("  http://192.168.1.50/  "));
        assertEquals("http://car.local:8080", BackgroundMonitor.normalizeLanBaseUrl("car.local:8080/"));
        assertEquals("https://car.tailnet.ts.net/base", BackgroundMonitor.normalizeLanBaseUrl("https://car.tailnet.ts.net/base///"));
        assertEquals("", BackgroundMonitor.normalizeLanBaseUrl(""));
        assertEquals("", BackgroundMonitor.normalizeLanBaseUrl(null));
        assertEquals("", BackgroundMonitor.normalizeLanBaseUrl("ftp://car.local"));
        assertEquals("", BackgroundMonitor.normalizeLanBaseUrl("http://"));
    }

    @Test
    public void topicPrefix_trimsSlashesAndDefaults() {
        assertEquals("cando", BackgroundMonitor.normalizeTopicPrefix(""));
        assertEquals("cando", BackgroundMonitor.normalizeTopicPrefix(null));
        assertEquals("cando", BackgroundMonitor.normalizeTopicPrefix("///"));
        assertEquals("my/cars", BackgroundMonitor.normalizeTopicPrefix(" /my/cars/ "));
    }

    @Test
    public void stateSyncAndPollingActive_includeChargingAndGearEntities() {
        String json = BackgroundMonitor.buildStateSyncJson(8001);
        assertTrue(json.contains("\"vehicle_gear_state\""));
        assertTrue(json.contains("\"cluster_vehicle_speed\""));
        assertTrue(json.contains("\"cond_charging\""));
        assertTrue(json.contains("\"ev_charging_power\""));
        assertTrue(json.contains("\"remaining_charge_time_dc\""));

        Map<String, String> charging = new HashMap<>();
        charging.put("cond_charging", "Charging In Progress");
        assertTrue(BackgroundMonitor.isActiveForPolling(charging));

        Map<String, String> driving = new HashMap<>();
        driving.put("vehicle_gear_state", "D");
        assertTrue(BackgroundMonitor.isActiveForPolling(driving));

        Map<String, String> parked = new HashMap<>();
        parked.put("vehicle_gear_state", "P");
        parked.put("cluster_vehicle_speed", "0");
        parked.put("cond_charging", "Not Charging");
        assertFalse(BackgroundMonitor.isActiveForPolling(parked));
    }
}
