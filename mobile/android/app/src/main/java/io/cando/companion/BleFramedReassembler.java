package io.cando.companion;

import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;

/**
 * Reassembles 2-byte [seq, flags] framed BLE notifications from CAN Do's
 * EVENT_STATE, PROVISION, or CATALOG_SUMMARY characteristics.
 * Mirrors FramedNotificationReassembler in mobile/src/ble/protocol.ts.
 */
public class BleFramedReassembler {
    public static final int CHUNK_FLAG_START = 0x01;
    public static final int CHUNK_FLAG_END = 0x02;
    private static final int MAX_PAYLOAD_BYTES = 8192;

    private Integer activeSeq = null;
    private final ByteArrayOutputStream buffer = new ByteArrayOutputStream();

    public void reset() {
        activeSeq = null;
        buffer.reset();
    }

    /**
     * Feeds a single GATT notification packet.
     *
     * @return Complete UTF-8 JSON payload when CHUNK_FLAG_END is received, or null while buffering.
     */
    public String feed(byte[] packet) {
        if (packet == null || packet.length < 2) {
            reset();
            return null;
        }
        int seq = packet[0] & 0xff;
        int flags = packet[1] & 0xff;
        int bodyLen = packet.length - 2;

        if ((flags & CHUNK_FLAG_START) != 0) {
            activeSeq = seq;
            buffer.reset();
        } else if (activeSeq == null || activeSeq != seq) {
            reset();
            return null;
        }

        if (buffer.size() + bodyLen > MAX_PAYLOAD_BYTES) {
            reset();
            return null;
        }
        if (bodyLen > 0) {
            buffer.write(packet, 2, bodyLen);
        }

        if ((flags & CHUNK_FLAG_END) != 0) {
            byte[] full = buffer.toByteArray();
            reset();
            return new String(full, StandardCharsets.UTF_8);
        }
        return null;
    }
}
