package com.hkmc.micom.protocol;

import java.util.Collections;
import java.util.HashMap;
import java.util.Map;

/* JADX INFO: loaded from: d:\Downloads\HKMC_Decompilation\framework\automotive.dex */
public abstract class CLUSTER {
    public static final byte CID = -61;
    public static final byte MID = 77;
    public static final byte MID_M = -51;

    public static class CALL {
        public static final byte ACTIVE = 2;
        public static final byte DISCONNECTION = 5;
        public static final byte INCOMING = 1;
        public static final byte OUTGOING = 4;
        public static final byte TERMINATION = 3;
    }

    public static class OPSTATE {
        public static final byte ACTIVE = 114;
        public static final byte AHARADIO = 16;
        public static final byte AM = 20;
        public static final byte ANDROID_AUTO = 111;
        public static final byte APPS = 1;
        public static final byte AUDIO_CD = 81;
        public static final byte AUX = 107;
        public static final byte AVOFF = 10;
        public static final byte BLUELINK = 122;
        public static final byte BT_STREAMING = 8;
        public static final byte CARLIFE = 91;
        public static final byte CAR_PLAY = 110;
        public static final byte DAB = 54;
        public static final byte DMB = 69;
        public static final byte DRM = 21;
        public static final byte EMERGENCY_CALL = 26;
        public static final byte FM = 17;
        public static final byte FM1 = 18;
        public static final byte FM2 = 19;
        public static final byte INCOMING = 113;
        public static final byte IPOD = 97;
        public static final byte ISDBT = 66;
        public static final byte KAOLAFM = 14;
        public static final byte MIRRORLINK = 90;
        public static final byte MP3_CD = 82;
        public static final byte MUSIC = 12;
        public static final byte MUSIC_STREAMING = 86;
        public static final byte OUTGOING = 116;
        public static final byte PANDORA = 13;
        public static final byte POWEROFF = 11;
        public static final byte QQ = 126;
        public static final byte RSA = 124;
        public static final byte SIGNAL_RECEIVING = 59;
        public static final byte SIGNAL_WEAK = 60;
        public static final byte SXM = 49;
        public static final byte TERMINATION = 115;
        public static final byte TMUCALL_END = 121;
        public static final byte USB_AUDIO = 101;
        public static final byte USB_VIDEO = 100;
        public static final byte UVO = 123;
        private static HashMap<Byte, String> sMap;

        /*  JADX ERROR: Failed to decode insn: 0x0006: UNKNOWN(0x20F8)
            jadx.core.utils.exceptions.DecodeException: Unknown instruction: '0x0006: UNKNOWN(0x20F8)'
            	at jadx.core.dex.instructions.InsnDecoder.decode(InsnDecoder.java:514)
            	at jadx.core.dex.instructions.InsnDecoder.lambda$process$0(InsnDecoder.java:51)
            	at jadx.plugins.input.dex.sections.DexCodeReader.visitInstructions(DexCodeReader.java:86)
            	at jadx.core.dex.instructions.InsnDecoder.process(InsnDecoder.java:46)
            	at jadx.core.dex.nodes.MethodNode.load(MethodNode.java:175)
            	at jadx.core.dex.nodes.ClassNode.load(ClassNode.java:462)
            	at jadx.core.dex.nodes.ClassNode.load(ClassNode.java:468)
            	at jadx.core.ProcessClass.process(ProcessClass.java:78)
            	at jadx.core.ProcessClass.generateCode(ProcessClass.java:127)
            	at jadx.core.dex.nodes.ClassNode.generateClassCode(ClassNode.java:405)
            	at jadx.core.dex.nodes.ClassNode.decompile(ClassNode.java:393)
            	at jadx.core.dex.nodes.ClassNode.getCode(ClassNode.java:343)
            */
        public static java.lang.String toString(byte r3) {
            /*
                java.util.HashMap<java.lang.Byte, java.lang.String> r1 = com.hkmc.micom.protocol.CLUSTER.OPSTATE.sMap
                java.lang.Byte.valueOf(r3)
                r2 = move-result
                // decode failed: Unknown instruction: '0x0006: UNKNOWN(0x20F8)'
                return r0
                int r0 = r0.length
                r0 = move-result
                java.lang.String r0 = (java.lang.String) r0
                if (r0 != 0) goto L10
                java.lang.String r0 = "Unknown"
                return r0
            */
            throw new UnsupportedOperationException("Method not decompiled: com.hkmc.micom.protocol.CLUSTER.OPSTATE.toString(byte):java.lang.String");
        }
    }

    public static class TMU_CALL {
        public static final byte ACN = 4;
        public static final byte CANADA_RSA = 3;
        public static final byte CENTER_CALL = 5;
        public static final byte HYUNDAI = 1;
        public static final byte KIA = 2;
        public static final byte KMA_911 = 12;
        public static final byte KMA_ESERVICEGUIDE = 14;
        public static final byte KMA_RSA = 13;
        public static final byte READY = 11;
        public static final byte SOS = 6;
    }

    public abstract int getILValue(String str);

    public abstract int getRXValue(String str);

    public abstract boolean isNewSpecification();

    /* JADX WARN: Enum visitor error
    java.lang.NullPointerException: Cannot invoke "java.util.List.iterator()" because the return value of "jadx.core.dex.nodes.MethodNode.getBasicBlocks()" is null
    	at jadx.core.dex.visitors.EnumVisitor.searchEnumSuperCtrInsn(EnumVisitor.java:495)
    	at jadx.core.dex.visitors.EnumVisitor.removeEnumMethods(EnumVisitor.java:616)
    	at jadx.core.dex.visitors.EnumVisitor.convertToEnum(EnumVisitor.java:193)
    	at jadx.core.dex.visitors.EnumVisitor.visit(EnumVisitor.java:102)
     */
    /* JADX WARN: Failed to restore enum class, 'enum' modifier and super class removed */
    private static final class TE_TX_TP {
        TP_TxHandleCon_H_UCLU_40(1),
        TP_TxHandleCon_H_UCLU_36(2),
        TP_TxHandleCon_H_UCLU_10(3),
        TP_TxHandleCon_H_UCLU_8(4),
        TP_TxHandleCon_H_UCLU_14(5),
        TP_TxHandleCon_H_UCLU_33(6),
        TP_TxHandleCon_H_UCLU_4(7),
        TP_TxHandleCon_H_UCLU_2(8),
        TP_TxHandleCon_H_UCLU_45(9),
        TP_TxHandleCon_H_UCLU_44(10),
        TP_TxHandleCon_H_UCLU_3(11),
        TP_TxHandleCon_H_UCLU_39(12),
        TP_TxHandleCon_H_UCLU_38(13),
        TP_TxHandleCon_H_UCLU_9(14),
        TP_TxHandleCon_H_UCLU_5(15),
        TP_TxHandleCon_H_UCLU_37(16),
        TP_TxHandleCon_H_UCLU_46(17),
        TP_TxHandleCon_H_UCLU_47(18),
        TP_TxHandleCon_H_UCLU_48(19),
        TP_TxHandleCon_H_U_Tx_35(20),
        TP_TxHandleCon_H_U_Tx_39(21),
        TP_TxHandleCon_H_U_Tx_49(22),
        TP_TxHandleCon_H_UCLU_6(23),
        TP_TxHandleCon_C_HUC_FAM_64(24),
        TP_TxHandleCon_H_UCLU_34(25),
        TP_TxHandleCon_H_UCLU_193(26),
        TP_TxHandleCon_H_UCLU_198(27),
        TP_TxHandleCon_H_UMKBD_184(82),
        TP_TxHandleCon_H_UHUD_202(120),
        TP_TxHandleCon_H_UHUD_203(121),
        TP_HU_HFname_HUD_73(122),
        TP_HU_HFno_HUD_72(123);

        private static Map<String, Integer> mMap = Collections.unmodifiableMap(initializeMapping());
        private final int value;

        /*  JADX ERROR: Method load error
            jadx.core.utils.exceptions.DecodeException: Load method exception: JadxRuntimeException: Failed to decode insn: 0x0005: UNKNOWN(0x00F1) in method: com.hkmc.micom.protocol.CLUSTER.TE_TX_TP.<init>(java.lang.String, int, int):void, file: d:\Downloads\HKMC_Decompilation\framework\automotive.dex
            	at jadx.core.dex.nodes.MethodNode.load(MethodNode.java:186)
            	at jadx.core.dex.nodes.ClassNode.load(ClassNode.java:462)
            	at jadx.core.dex.nodes.ClassNode.load(ClassNode.java:468)
            	at jadx.core.ProcessClass.process(ProcessClass.java:78)
            	at jadx.core.ProcessClass.generateCode(ProcessClass.java:127)
            	at jadx.core.dex.nodes.ClassNode.generateClassCode(ClassNode.java:405)
            	at jadx.core.dex.nodes.ClassNode.decompile(ClassNode.java:393)
            	at jadx.core.dex.nodes.ClassNode.getCode(ClassNode.java:343)
            Caused by: jadx.core.utils.exceptions.JadxRuntimeException: Failed to decode insn: 0x0005: UNKNOWN(0x00F1)
            	at jadx.core.dex.instructions.InsnDecoder.lambda$process$0(InsnDecoder.java:57)
            	at jadx.plugins.input.dex.sections.DexCodeReader.visitInstructions(DexCodeReader.java:86)
            	at jadx.core.dex.instructions.InsnDecoder.process(InsnDecoder.java:46)
            	at jadx.core.dex.nodes.MethodNode.load(MethodNode.java:175)
            	... 7 more
            Caused by: jadx.core.utils.exceptions.DecodeException: Unknown instruction: '0x0005: UNKNOWN(0x00F1)'
            	at jadx.core.dex.instructions.InsnDecoder.decode(InsnDecoder.java:514)
            	at jadx.core.dex.instructions.InsnDecoder.lambda$process$0(InsnDecoder.java:51)
            	... 10 more
            */
        private TE_TX_TP(int r3) {
            /*
            // Can't load method instructions: Load method exception: JadxRuntimeException: Failed to decode insn: 0x0005: UNKNOWN(0x00F1) in method: com.hkmc.micom.protocol.CLUSTER.TE_TX_TP.<init>(java.lang.String, int, int):void, file: d:\Downloads\HKMC_Decompilation\framework\automotive.dex
            */
            throw new UnsupportedOperationException("Method not decompiled: com.hkmc.micom.protocol.CLUSTER.TE_TX_TP.<init>(java.lang.String, int, int):void");
        }

        /*  JADX ERROR: Failed to decode insn: 0x0000: UNKNOWN(0x10F2)
            jadx.core.utils.exceptions.DecodeException: Unknown instruction: '0x0000: UNKNOWN(0x10F2)'
            	at jadx.core.dex.instructions.InsnDecoder.decode(InsnDecoder.java:514)
            	at jadx.core.dex.instructions.InsnDecoder.lambda$process$0(InsnDecoder.java:51)
            	at jadx.plugins.input.dex.sections.DexCodeReader.visitInstructions(DexCodeReader.java:86)
            	at jadx.core.dex.instructions.InsnDecoder.process(InsnDecoder.java:46)
            	at jadx.core.dex.nodes.MethodNode.load(MethodNode.java:175)
            	at jadx.core.dex.nodes.ClassNode.load(ClassNode.java:462)
            	at jadx.core.dex.nodes.ClassNode.load(ClassNode.java:468)
            	at jadx.core.ProcessClass.process(ProcessClass.java:78)
            	at jadx.core.ProcessClass.generateCode(ProcessClass.java:127)
            	at jadx.core.dex.nodes.ClassNode.generateClassCode(ClassNode.java:405)
            	at jadx.core.dex.nodes.ClassNode.decompile(ClassNode.java:393)
            	at jadx.core.dex.nodes.ClassNode.getCode(ClassNode.java:343)
            */
        private int getValue() {
            /*
                r1 = this;
                // decode failed: Unknown instruction: '0x0000: UNKNOWN(0x10F2)'
                return r0
                return r0
            */
            throw new UnsupportedOperationException("Method not decompiled: com.hkmc.micom.protocol.CLUSTER.TE_TX_TP.getValue():int");
        }

        /*  JADX ERROR: Failed to decode insn: 0x0015: UNKNOWN(0x10F8)
            jadx.core.utils.exceptions.DecodeException: Unknown instruction: '0x0015: UNKNOWN(0x10F8)'
            	at jadx.core.dex.instructions.InsnDecoder.decode(InsnDecoder.java:514)
            	at jadx.core.dex.instructions.InsnDecoder.lambda$process$0(InsnDecoder.java:51)
            	at jadx.plugins.input.dex.sections.DexCodeReader.visitInstructions(DexCodeReader.java:86)
            	at jadx.core.dex.instructions.InsnDecoder.process(InsnDecoder.java:46)
            	at jadx.core.dex.nodes.MethodNode.load(MethodNode.java:175)
            	at jadx.core.dex.nodes.ClassNode.load(ClassNode.java:462)
            	at jadx.core.dex.nodes.ClassNode.load(ClassNode.java:468)
            	at jadx.core.ProcessClass.process(ProcessClass.java:78)
            	at jadx.core.ProcessClass.generateCode(ProcessClass.java:127)
            	at jadx.core.dex.nodes.ClassNode.generateClassCode(ClassNode.java:405)
            	at jadx.core.dex.nodes.ClassNode.decompile(ClassNode.java:393)
            	at jadx.core.dex.nodes.ClassNode.getCode(ClassNode.java:343)
            */
        public static int getValue(java.lang.String r2) {
            /*
                r0 = -1
                java.util.Map<java.lang.String, java.lang.Integer> r1 = com.hkmc.micom.protocol.CLUSTER.TE_TX_TP.mMap
                if (r1 == 0) goto L19
                java.util.Map<java.lang.String, java.lang.Integer> r1 = com.hkmc.micom.protocol.CLUSTER.TE_TX_TP.mMap
                r1.containsKey(r2)
                r1 = move-result
                if (r1 == 0) goto L19
                java.util.Map<java.lang.String, java.lang.Integer> r1 = com.hkmc.micom.protocol.CLUSTER.TE_TX_TP.mMap
                r1.get(r2)
                r1 = move-result
                java.lang.Integer r1 = (java.lang.Integer) r1
                // decode failed: Unknown instruction: '0x0015: UNKNOWN(0x10F8)'
                return
                r0 = r0
                r0 = move-result
                return r0
            */
            throw new UnsupportedOperationException("Method not decompiled: com.hkmc.micom.protocol.CLUSTER.TE_TX_TP.getValue(java.lang.String):int");
        }

        /*  JADX ERROR: Failed to decode insn: 0x000F: UNKNOWN(0x10F8)
            jadx.core.utils.exceptions.DecodeException: Unknown instruction: '0x000F: UNKNOWN(0x10F8)'
            	at jadx.core.dex.instructions.InsnDecoder.decode(InsnDecoder.java:514)
            	at jadx.core.dex.instructions.InsnDecoder.lambda$process$0(InsnDecoder.java:51)
            	at jadx.plugins.input.dex.sections.DexCodeReader.visitInstructions(DexCodeReader.java:86)
            	at jadx.core.dex.instructions.InsnDecoder.process(InsnDecoder.java:46)
            	at jadx.core.dex.nodes.MethodNode.load(MethodNode.java:175)
            	at jadx.core.dex.nodes.ClassNode.load(ClassNode.java:462)
            	at jadx.core.dex.nodes.ClassNode.load(ClassNode.java:468)
            	at jadx.core.ProcessClass.process(ProcessClass.java:78)
            	at jadx.core.ProcessClass.generateCode(ProcessClass.java:127)
            	at jadx.core.dex.nodes.ClassNode.generateClassCode(ClassNode.java:405)
            	at jadx.core.dex.nodes.ClassNode.decompile(ClassNode.java:393)
            	at jadx.core.dex.nodes.ClassNode.getCode(ClassNode.java:343)
            */
        private static java.util.Map<java.lang.String, java.lang.Integer> initializeMapping() {
            /*
                java.util.HashMap r3 = new java.util.HashMap
                r3.<init>()
                values()
                r0 = move-result
                int r2 = r0.length
                r1 = 0
                if (r1 >= r2) goto L21
                r4 = r0[r1]
                // decode failed: Unknown instruction: '0x000F: UNKNOWN(0x10F8)'
                return
                r0 = r0
                r5 = move-result
                r4.getValue()
                r6 = move-result
                java.lang.Integer.valueOf(r6)
                r6 = move-result
                r3.put(r5, r6)
                int r1 = r1 + 1
                goto Lb
                return r3
            */
            throw new UnsupportedOperationException("Method not decompiled: com.hkmc.micom.protocol.CLUSTER.TE_TX_TP.initializeMapping():java.util.Map");
        }

        /*  JADX ERROR: Failed to decode insn: 0x0002: UNKNOWN(0x10F8)
            jadx.core.utils.exceptions.DecodeException: Unknown instruction: '0x0002: UNKNOWN(0x10F8)'
            	at jadx.core.dex.instructions.InsnDecoder.decode(InsnDecoder.java:514)
            	at jadx.core.dex.instructions.InsnDecoder.lambda$process$0(InsnDecoder.java:51)
            	at jadx.plugins.input.dex.sections.DexCodeReader.visitInstructions(DexCodeReader.java:86)
            	at jadx.core.dex.instructions.InsnDecoder.process(InsnDecoder.java:46)
            	at jadx.core.dex.nodes.MethodNode.load(MethodNode.java:175)
            	at jadx.core.dex.nodes.ClassNode.load(ClassNode.java:462)
            	at jadx.core.dex.nodes.ClassNode.load(ClassNode.java:468)
            	at jadx.core.ProcessClass.process(ProcessClass.java:78)
            	at jadx.core.ProcessClass.generateCode(ProcessClass.java:127)
            	at jadx.core.dex.nodes.ClassNode.generateClassCode(ClassNode.java:405)
            	at jadx.core.dex.nodes.ClassNode.decompile(ClassNode.java:393)
            	at jadx.core.dex.nodes.ClassNode.getCode(ClassNode.java:343)
            */
        public static com.hkmc.micom.protocol.CLUSTER.TE_TX_TP[] values() {
            /*
                com.hkmc.micom.protocol.CLUSTER$TE_TX_TP[] r0 = com.hkmc.micom.protocol.CLUSTER.TE_TX_TP.$VALUES
                // decode failed: Unknown instruction: '0x0002: UNKNOWN(0x10F8)'
                r0 = move-result
                com.hkmc.micom.protocol.CLUSTER$TE_TX_TP[] r0 = (com.hkmc.micom.protocol.CLUSTER.TE_TX_TP[]) r0
                return r0
            */
            throw new UnsupportedOperationException("Method not decompiled: com.hkmc.micom.protocol.CLUSTER.TE_TX_TP.values():com.hkmc.micom.protocol.CLUSTER$TE_TX_TP[]");
        }

        public static TE_TX_TP valueOf(String name) {
            return (TE_TX_TP) Enum.valueOf(TE_TX_TP.class, name);
        }
    }

    public int getTPValue(String key) {
        return TE_TX_TP.getValue(key);
    }

    public String getKey(int value) {
        return null;
    }
}
