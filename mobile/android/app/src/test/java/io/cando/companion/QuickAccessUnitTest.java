package io.cando.companion;

import org.junit.Test;

import java.nio.charset.StandardCharsets;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

public class QuickAccessUnitTest {

    private static byte[] packet(int seq, int flags, String body) {
        byte[] b = body.getBytes(StandardCharsets.UTF_8);
        byte[] out = new byte[b.length + 2];
        out[0] = (byte) (seq & 0xff);
        out[1] = (byte) (flags & 0xff);
        System.arraycopy(b, 0, out, 2, b.length);
        return out;
    }

    @Test
    public void bleFramedReassembler_singleAndMultiChunk() {
        BleFramedReassembler reasm = new BleFramedReassembler();

        // Single-chunk ACK
        String single = reasm.feed(packet(1, BleFramedReassembler.CHUNK_FLAG_START | BleFramedReassembler.CHUNK_FLAG_END, "{\"t\":\"ack\",\"id\":7,\"ok\":true}"));
        assertEquals("{\"t\":\"ack\",\"id\":7,\"ok\":true}", single);

        // 3-chunk MTU-23 fragmented state_sync response
        assertNull(reasm.feed(packet(2, BleFramedReassembler.CHUNK_FLAG_START, "{\"t\":\"sync\",\"id\":8,")));
        assertNull(reasm.feed(packet(2, 0, "\"states\":{\"door_locks\":\"Locked\"")));
        String full = reasm.feed(packet(2, BleFramedReassembler.CHUNK_FLAG_END, "}}"));
        assertEquals("{\"t\":\"sync\",\"id\":8,\"states\":{\"door_locks\":\"Locked\"}}", full);

        // Sequence mismatch resets cleanly
        assertNull(reasm.feed(packet(5, BleFramedReassembler.CHUNK_FLAG_START, "{\"partial\":")));
        assertNull(reasm.feed(packet(6, BleFramedReassembler.CHUNK_FLAG_END, "1}")));

        // Short/malformed packet returns null
        assertNull(reasm.feed(new byte[]{0x01}));
    }

    @Test
    public void quickActionResolver_lockUnlockAndSecurityCheck() {
        assertTrue(QuickActionResolver.isUnlockAction(QuickActionResolver.ACTION_UNLOCK, QuickActionResolver.DOOR_UNLOCKED));
        assertTrue(QuickActionResolver.isUnlockAction(QuickActionResolver.ACTION_TOGGLE_LOCK, QuickActionResolver.DOOR_LOCKED));
        assertFalse(QuickActionResolver.isUnlockAction(QuickActionResolver.ACTION_TOGGLE_LOCK, QuickActionResolver.DOOR_UNLOCKED));
        assertFalse(QuickActionResolver.isUnlockAction(QuickActionResolver.ACTION_LOCK, QuickActionResolver.DOOR_LOCKED));

        QuickActionResolver.ResolvedCommand unlockCmd = QuickActionResolver.resolve(
            QuickActionResolver.ACTION_TOGGLE_LOCK,
            QuickActionResolver.DOOR_LOCKED,
            false,
            false,
            22.0,
            false,
            false,
            false,
            15
        );
        assertNotNull(unlockCmd);
        assertEquals("door_locks", unlockCmd.entity);
        assertEquals("unlock", unlockCmd.command);
        assertEquals(QuickActionResolver.ACTION_UNLOCK, unlockCmd.resolvedAction);
    }

    @Test
    public void quickActionResolver_climateAndPreconPayloads() {
        QuickActionResolver.ResolvedCommand climateStart = QuickActionResolver.resolve(
            QuickActionResolver.ACTION_TOGGLE_CLIMATE,
            QuickActionResolver.DOOR_LOCKED,
            false,
            false,
            23.5,
            true,
            false,
            true,
            20
        );
        assertNotNull(climateStart);
        assertEquals("remote_climate_tmu", climateStart.entity);
        assertEquals(
            "{\"action\":\"start\",\"temp\":23.5,\"defrost\":true,\"rear_defrost\":false,\"steering_heat\":true,\"duration\":1200}",
            climateStart.command
        );

        QuickActionResolver.ResolvedCommand climateStop = QuickActionResolver.resolve(
            QuickActionResolver.ACTION_TOGGLE_CLIMATE,
            QuickActionResolver.DOOR_LOCKED,
            true,
            false,
            23.5,
            true,
            false,
            true,
            20
        );
        assertNotNull(climateStop);
        assertEquals("{\"action\":\"stop\"}", climateStop.command);

        QuickActionResolver.ResolvedCommand preconStart = QuickActionResolver.resolve(
            QuickActionResolver.ACTION_TOGGLE_PRECON,
            QuickActionResolver.DOOR_LOCKED,
            false,
            false,
            22.0,
            false,
            false,
            false,
            15
        );
        assertNotNull(preconStart);
        assertEquals("battery_preconditioning", preconStart.entity);
        assertEquals("{\"mode\":\"persistent\",\"action\":\"start\"}", preconStart.command);

        QuickActionResolver.ResolvedCommand preconStop = QuickActionResolver.resolve(
            QuickActionResolver.ACTION_TOGGLE_PRECON,
            QuickActionResolver.DOOR_LOCKED,
            false,
            true,
            22.0,
            false,
            false,
            false,
            15
        );
        assertNotNull(preconStop);
        assertEquals("{\"mode\":\"cancel\",\"action\":\"stop\"}", preconStop.command);
    }

    @Test
    public void quickActionResolver_stateParsersAndFormatting() {
        assertEquals(QuickActionResolver.DOOR_LOCKED, QuickActionResolver.parseDoorLockState("Locked / Lock"));
        assertEquals(QuickActionResolver.DOOR_UNLOCKED, QuickActionResolver.parseDoorLockState("Unlocked / Unlock"));
        assertTrue(QuickActionResolver.parseClimateActive("Remote Climate Active"));
        assertFalse(QuickActionResolver.parseClimateActive("Remote Climate Off"));
        assertTrue(QuickActionResolver.parsePreconActive("Preconditioning Active / Heating Running", ""));
        assertTrue(QuickActionResolver.parsePreconActive("", "Persistent"));
        assertFalse(QuickActionResolver.parsePreconActive("Preconditioning Off / Idle", "Cancel / Off"));
        assertEquals("79%", QuickActionResolver.parseSocPercentText("78.6%"));
        assertEquals("72°F", QuickActionResolver.formatTempLabel(22.0, "imperial"));
        assertEquals("22°C", QuickActionResolver.formatTempLabel(22.0, "metric"));
    }
}
