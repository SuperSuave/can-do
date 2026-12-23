package io.cando.companion;

import org.junit.Test;

import java.util.Map;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

public class BackgroundRemoteParserUnitTest {

    @Test
    public void parseLanStatesJson_extractsStringStatesAndSkipsInvalidItems() {
        String body = "["
            + "{\"entity\":\"cond_charging\",\"state\":\"Charging In Progress\",\"name\":\"Charging\"},"
            + "{\"entity\":\"bms_display_soc\",\"state\":\"64%\"},"
            + "{\"entity\":\"\" ,\"state\":\"ignored\"},"
            + "{\"entity\":\"missing_state\"},"
            + "{\"entity\":\"numeric_state\",\"state\":12},"
            + "{\"entity\":\"boolean_state\",\"state\":true},"
            + "{\"entity\":\"null_state\",\"state\":null},"
            + "\"not-an-object\","
            + "{\"entity\":\"quoted_state\",\"state\":\"say \\\"hi\\\"\"}"
            + "]";
        Map<String, String> states = BackgroundRemoteParser.parseLanStatesJson(body);
        assertNotNull(states);
        assertEquals(3, states.size());
        assertEquals("Charging In Progress", states.get("cond_charging"));
        assertEquals("64%", states.get("bms_display_soc"));
        assertEquals("say \"hi\"", states.get("quoted_state"));
        assertFalse(states.containsKey("numeric_state"));
        assertFalse(states.containsKey("boolean_state"));
        assertFalse(states.containsKey("missing_state"));
    }

    @Test
    public void parseLanStatesJson_rejectsEmptyAndMalformedInput() {
        assertNull(BackgroundRemoteParser.parseLanStatesJson(null));
        assertNull(BackgroundRemoteParser.parseLanStatesJson(""));
        assertNull(BackgroundRemoteParser.parseLanStatesJson("   "));
        assertNull(BackgroundRemoteParser.parseLanStatesJson("[]"));
        assertNull(BackgroundRemoteParser.parseLanStatesJson("[{}]"));
        assertNull(BackgroundRemoteParser.parseLanStatesJson("{\"entity\":\"x\",\"state\":\"y\"}"));
        assertNull(BackgroundRemoteParser.parseLanStatesJson("not json"));
        assertNull(BackgroundRemoteParser.parseLanStatesJson("[{\"entity\":\"x\",\"state\":\"y\"}"));
    }

    @Test
    public void parseMqttStatusOnline_handlesPlainTextAndJsonPayloads() {
        assertTrue(BackgroundRemoteParser.parseMqttStatusOnline("online"));
        assertTrue(BackgroundRemoteParser.parseMqttStatusOnline("  ONLINE  "));
        assertTrue(BackgroundRemoteParser.parseMqttStatusOnline("{\"online\":true}"));
        assertTrue(BackgroundRemoteParser.parseMqttStatusOnline("{\"online\":true,\"fw\":\"1.0\"}"));
        assertTrue(BackgroundRemoteParser.parseMqttStatusOnline("{\"state\":\"online\"}"));
        assertTrue(BackgroundRemoteParser.parseMqttStatusOnline("{\"status\":\"ONLINE\"}"));

        assertFalse(BackgroundRemoteParser.parseMqttStatusOnline("offline"));
        assertFalse(BackgroundRemoteParser.parseMqttStatusOnline("  OFFLINE "));
        assertFalse(BackgroundRemoteParser.parseMqttStatusOnline("{\"online\":false}"));
        assertFalse(BackgroundRemoteParser.parseMqttStatusOnline("{\"state\":\"offline\"}"));
        assertFalse(BackgroundRemoteParser.parseMqttStatusOnline("{\"status\":\"error\"}"));
        assertFalse(BackgroundRemoteParser.parseMqttStatusOnline("{}"));
        assertFalse(BackgroundRemoteParser.parseMqttStatusOnline(""));
        assertFalse(BackgroundRemoteParser.parseMqttStatusOnline(null));
        assertFalse(BackgroundRemoteParser.parseMqttStatusOnline("not-json"));
    }

    @Test
    public void mqttStatusGating_requiresConnectionAndOnlineDevice() {
        assertFalse(BackgroundRemoteParser.shouldEvaluateMqttStates(false, false));
        assertFalse(BackgroundRemoteParser.shouldEvaluateMqttStates(false, true));
        assertFalse(BackgroundRemoteParser.shouldEvaluateMqttStates(true, false));
        assertTrue(BackgroundRemoteParser.shouldEvaluateMqttStates(true, true));

        boolean connected = true;
        boolean deviceOnline = BackgroundRemoteParser.parseMqttStatusOnline("online");
        assertTrue(BackgroundRemoteParser.shouldEvaluateMqttStates(connected, deviceOnline));
        deviceOnline = BackgroundRemoteParser.parseMqttStatusOnline("offline");
        assertFalse(BackgroundRemoteParser.shouldEvaluateMqttStates(connected, deviceOnline));
        deviceOnline = BackgroundRemoteParser.parseMqttStatusOnline("{\"online\":false}");
        assertFalse(BackgroundRemoteParser.shouldEvaluateMqttStates(connected, deviceOnline));
        deviceOnline = BackgroundRemoteParser.parseMqttStatusOnline("{\"status\":\"online\"}");
        assertTrue(BackgroundRemoteParser.shouldEvaluateMqttStates(connected, deviceOnline));
    }
}
