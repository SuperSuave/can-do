package com.hkmc.micom.protocol.cluster;

import com.hkmc.micom.protocol.CLUSTER;
import java.util.Collections;
import java.util.Map;

/* JADX INFO: loaded from: d:\Downloads\HKMC_Decompilation\framework\automotive.dex */
public final class UNIClusterProtocol extends CLUSTER {
    /*  JADX ERROR: Method load error
        jadx.core.utils.exceptions.DecodeException: Load method exception: JadxRuntimeException: Failed to decode insn: 0x001F: UNKNOWN(0x20F8) in method: com.hkmc.micom.protocol.cluster.UNIClusterProtocol.isNewSpecification():boolean, file: d:\Downloads\HKMC_Decompilation\framework\automotive.dex
        	at jadx.core.dex.nodes.MethodNode.load(MethodNode.java:186)
        	at jadx.core.dex.nodes.ClassNode.load(ClassNode.java:462)
        	at jadx.core.ProcessClass.process(ProcessClass.java:78)
        	at jadx.core.ProcessClass.generateCode(ProcessClass.java:127)
        	at jadx.core.dex.nodes.ClassNode.generateClassCode(ClassNode.java:405)
        	at jadx.core.dex.nodes.ClassNode.decompile(ClassNode.java:393)
        	at jadx.core.dex.nodes.ClassNode.getCode(ClassNode.java:343)
        Caused by: jadx.core.utils.exceptions.JadxRuntimeException: Failed to decode insn: 0x001F: UNKNOWN(0x20F8)
        	at jadx.core.dex.instructions.InsnDecoder.lambda$process$0(InsnDecoder.java:57)
        	at jadx.plugins.input.dex.sections.DexCodeReader.visitInstructions(DexCodeReader.java:86)
        	at jadx.core.dex.instructions.InsnDecoder.process(InsnDecoder.java:46)
        	at jadx.core.dex.nodes.MethodNode.load(MethodNode.java:175)
        	... 6 more
        Caused by: jadx.core.utils.exceptions.DecodeException: Unknown instruction: '0x001F: UNKNOWN(0x20F8)'
        	at jadx.core.dex.instructions.InsnDecoder.decode(InsnDecoder.java:514)
        	at jadx.core.dex.instructions.InsnDecoder.lambda$process$0(InsnDecoder.java:51)
        	... 9 more
        */
    @Override // com.hkmc.micom.protocol.CLUSTER
    public boolean isNewSpecification() {
        /*
        // Can't load method instructions: Load method exception: JadxRuntimeException: Failed to decode insn: 0x001F: UNKNOWN(0x20F8) in method: com.hkmc.micom.protocol.cluster.UNIClusterProtocol.isNewSpecification():boolean, file: d:\Downloads\HKMC_Decompilation\framework\automotive.dex
        */
        throw new UnsupportedOperationException("Method not decompiled: com.hkmc.micom.protocol.cluster.UNIClusterProtocol.isNewSpecification():boolean");
    }

    /* JADX WARN: Enum visitor error
    java.lang.NullPointerException: Cannot invoke "jadx.core.dex.nodes.BlockNode.getPredecessors()" because "this.exitBlock" is null
    	at jadx.core.dex.nodes.MethodNode.getPreExitBlocks(MethodNode.java:416)
    	at jadx.core.utils.InsnUtils.searchSingleReturnInsn(InsnUtils.java:118)
    	at jadx.core.dex.visitors.EnumVisitor.simpleValueOfMth(EnumVisitor.java:691)
    	at jadx.core.dex.visitors.EnumVisitor.removeEnumMethods(EnumVisitor.java:642)
    	at jadx.core.dex.visitors.EnumVisitor.convertToEnum(EnumVisitor.java:193)
    	at jadx.core.dex.visitors.EnumVisitor.visit(EnumVisitor.java:102)
     */
    /* JADX WARN: Failed to restore enum class, 'enum' modifier and super class removed */
    private static final class TE_TX_IL {
        HD_SPS_ChannelNo,
        SXM_ChannelNo,
        HU_LanguageInfo,
        HU_NaviDisp,
        HU_NaviStatus,
        HU_DistanceUnit,
        HU_NaviCamSettingStatus,
        HU_OpState_New,
        HU_Frequency_Unit,
        HU_User_Input,
        FM_Decimal_Point,
        HU_Track_Number_New,
        HU_Play_time_Sec_New,
        HU_Play_time_Min_New,
        HU_Play_time_Hour_New,
        HU_Frequency_New,
        All_HU_CLU_PE_04,
        All_HU_CLU_PE_05,
        All_HU_CLU_PE_06,
        DATC_ServiceFollowing,
        HU_WeatherInfo,
        All_Cluster_Req,
        HU_WelcomeReady,
        HU_CurPosition,
        HU_CLU_BlueLight,
        Lamp_AutoLtSnsrHorVal_Req,
        HU_OpState,
        HU_Track_Number,
        HU_Play_time_Sec,
        HU_Play_time_Min,
        HU_Play_time_Hour,
        HU_Frequency,
        All_HU_CLU_PE_01;

        private static Map<String, Integer> mMap = Collections.unmodifiableMap(initializeMapping());

        /*  JADX ERROR: Failed to decode insn: 0x0000: UNKNOWN(0x10F8)
            jadx.core.utils.exceptions.DecodeException: Unknown instruction: '0x0000: UNKNOWN(0x10F8)'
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
                // decode failed: Unknown instruction: '0x0000: UNKNOWN(0x10F8)'
                return r0
                r0 = r0
                r0 = move-result
                return r0
            */
            throw new UnsupportedOperationException("Method not decompiled: com.hkmc.micom.protocol.cluster.UNIClusterProtocol.TE_TX_IL.getValue():int");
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
                java.util.Map<java.lang.String, java.lang.Integer> r1 = com.hkmc.micom.protocol.cluster.UNIClusterProtocol.TE_TX_IL.mMap
                if (r1 == 0) goto L19
                java.util.Map<java.lang.String, java.lang.Integer> r1 = com.hkmc.micom.protocol.cluster.UNIClusterProtocol.TE_TX_IL.mMap
                r1.containsKey(r2)
                r1 = move-result
                if (r1 == 0) goto L19
                java.util.Map<java.lang.String, java.lang.Integer> r1 = com.hkmc.micom.protocol.cluster.UNIClusterProtocol.TE_TX_IL.mMap
                r1.get(r2)
                r1 = move-result
                java.lang.Integer r1 = (java.lang.Integer) r1
                // decode failed: Unknown instruction: '0x0015: UNKNOWN(0x10F8)'
                return
                r0 = r0
                r0 = move-result
                return r0
            */
            throw new UnsupportedOperationException("Method not decompiled: com.hkmc.micom.protocol.cluster.UNIClusterProtocol.TE_TX_IL.getValue(java.lang.String):int");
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
            throw new UnsupportedOperationException("Method not decompiled: com.hkmc.micom.protocol.cluster.UNIClusterProtocol.TE_TX_IL.initializeMapping():java.util.Map");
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
        public static com.hkmc.micom.protocol.cluster.UNIClusterProtocol.TE_TX_IL[] values() {
            /*
                com.hkmc.micom.protocol.cluster.UNIClusterProtocol$TE_TX_IL[] r0 = com.hkmc.micom.protocol.cluster.UNIClusterProtocol.TE_TX_IL.$VALUES
                // decode failed: Unknown instruction: '0x0002: UNKNOWN(0x10F8)'
                r0 = move-result
                com.hkmc.micom.protocol.cluster.UNIClusterProtocol$TE_TX_IL[] r0 = (com.hkmc.micom.protocol.cluster.UNIClusterProtocol.TE_TX_IL[]) r0
                return r0
            */
            throw new UnsupportedOperationException("Method not decompiled: com.hkmc.micom.protocol.cluster.UNIClusterProtocol.TE_TX_IL.values():com.hkmc.micom.protocol.cluster.UNIClusterProtocol$TE_TX_IL[]");
        }

        static /* synthetic */ Map access$200() {
            return mMap;
        }

        public static TE_TX_IL valueOf(String name) {
            return (TE_TX_IL) Enum.valueOf(TE_TX_IL.class, name);
        }
    }

    @Override // com.hkmc.micom.protocol.CLUSTER
    public int getILValue(String key) {
        return TE_TX_IL.getValue(key);
    }

    /* JADX WARN: Enum visitor error
    java.lang.NullPointerException: Cannot invoke "jadx.core.dex.nodes.BlockNode.getPredecessors()" because "this.exitBlock" is null
    	at jadx.core.dex.nodes.MethodNode.getPreExitBlocks(MethodNode.java:416)
    	at jadx.core.utils.InsnUtils.searchSingleReturnInsn(InsnUtils.java:118)
    	at jadx.core.dex.visitors.EnumVisitor.simpleValueOfMth(EnumVisitor.java:691)
    	at jadx.core.dex.visitors.EnumVisitor.removeEnumMethods(EnumVisitor.java:642)
    	at jadx.core.dex.visitors.EnumVisitor.convertToEnum(EnumVisitor.java:193)
    	at jadx.core.dex.visitors.EnumVisitor.visit(EnumVisitor.java:102)
     */
    /* JADX WARN: Failed to restore enum class, 'enum' modifier and super class removed */
    private static final class TE_RX_IL {
        All_Datc_Resp,
        CF_CLU_WelcomeStartReq,
        Lamp_AutoLtSnsrHorVals,
        CLU_RhstaSwiSta;

        private static Map<String, Integer> mMap = Collections.unmodifiableMap(initializeMapping());

        /* JADX INFO: Access modifiers changed from: private */
        /*  JADX ERROR: Method load error
            jadx.core.utils.exceptions.DecodeException: Load method exception: JadxRuntimeException: Failed to decode insn: 0x0029: UNKNOWN(0xFFE8) in method: com.hkmc.micom.protocol.cluster.UNIClusterProtocol.TE_RX_IL.getKey(int):java.lang.String, file: d:\Downloads\HKMC_Decompilation\framework\automotive.dex
            	at jadx.core.dex.nodes.MethodNode.load(MethodNode.java:186)
            	at jadx.core.dex.nodes.ClassNode.load(ClassNode.java:462)
            	at jadx.core.dex.nodes.ClassNode.load(ClassNode.java:468)
            	at jadx.core.ProcessClass.process(ProcessClass.java:78)
            	at jadx.core.ProcessClass.generateCode(ProcessClass.java:127)
            	at jadx.core.dex.nodes.ClassNode.generateClassCode(ClassNode.java:405)
            	at jadx.core.dex.nodes.ClassNode.decompile(ClassNode.java:393)
            	at jadx.core.dex.nodes.ClassNode.getCode(ClassNode.java:343)
            Caused by: jadx.core.utils.exceptions.JadxRuntimeException: Failed to decode insn: 0x0029: UNKNOWN(0xFFE8)
            	at jadx.core.dex.instructions.InsnDecoder.lambda$process$0(InsnDecoder.java:57)
            	at jadx.plugins.input.dex.sections.DexCodeReader.visitInstructions(DexCodeReader.java:86)
            	at jadx.core.dex.instructions.InsnDecoder.process(InsnDecoder.java:46)
            	at jadx.core.dex.nodes.MethodNode.load(MethodNode.java:175)
            	... 7 more
            Caused by: jadx.core.utils.exceptions.DecodeException: Unknown instruction: '0x0029: UNKNOWN(0xFFE8)'
            	at jadx.core.dex.instructions.InsnDecoder.decode(InsnDecoder.java:514)
            	at jadx.core.dex.instructions.InsnDecoder.lambda$process$0(InsnDecoder.java:51)
            	... 10 more
            */
        public static java.lang.String getKey(int r0) {
            /*
            // Can't load method instructions: Load method exception: JadxRuntimeException: Failed to decode insn: 0x0029: UNKNOWN(0xFFE8) in method: com.hkmc.micom.protocol.cluster.UNIClusterProtocol.TE_RX_IL.getKey(int):java.lang.String, file: d:\Downloads\HKMC_Decompilation\framework\automotive.dex
            */
            throw new UnsupportedOperationException("Method not decompiled: com.hkmc.micom.protocol.cluster.UNIClusterProtocol.TE_RX_IL.getKey(int):java.lang.String");
        }

        /*  JADX ERROR: Failed to decode insn: 0x0000: UNKNOWN(0x10F8)
            jadx.core.utils.exceptions.DecodeException: Unknown instruction: '0x0000: UNKNOWN(0x10F8)'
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
                // decode failed: Unknown instruction: '0x0000: UNKNOWN(0x10F8)'
                return r0
                r0 = r0
                r0 = move-result
                return r0
            */
            throw new UnsupportedOperationException("Method not decompiled: com.hkmc.micom.protocol.cluster.UNIClusterProtocol.TE_RX_IL.getValue():int");
        }

        /* JADX INFO: Access modifiers changed from: private */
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
                java.util.Map<java.lang.String, java.lang.Integer> r1 = com.hkmc.micom.protocol.cluster.UNIClusterProtocol.TE_RX_IL.mMap
                if (r1 == 0) goto L19
                java.util.Map<java.lang.String, java.lang.Integer> r1 = com.hkmc.micom.protocol.cluster.UNIClusterProtocol.TE_RX_IL.mMap
                r1.containsKey(r2)
                r1 = move-result
                if (r1 == 0) goto L19
                java.util.Map<java.lang.String, java.lang.Integer> r1 = com.hkmc.micom.protocol.cluster.UNIClusterProtocol.TE_RX_IL.mMap
                r1.get(r2)
                r1 = move-result
                java.lang.Integer r1 = (java.lang.Integer) r1
                // decode failed: Unknown instruction: '0x0015: UNKNOWN(0x10F8)'
                return
                r0 = r0
                r0 = move-result
                return r0
            */
            throw new UnsupportedOperationException("Method not decompiled: com.hkmc.micom.protocol.cluster.UNIClusterProtocol.TE_RX_IL.getValue(java.lang.String):int");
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
            throw new UnsupportedOperationException("Method not decompiled: com.hkmc.micom.protocol.cluster.UNIClusterProtocol.TE_RX_IL.initializeMapping():java.util.Map");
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
        public static com.hkmc.micom.protocol.cluster.UNIClusterProtocol.TE_RX_IL[] values() {
            /*
                com.hkmc.micom.protocol.cluster.UNIClusterProtocol$TE_RX_IL[] r0 = com.hkmc.micom.protocol.cluster.UNIClusterProtocol.TE_RX_IL.$VALUES
                // decode failed: Unknown instruction: '0x0002: UNKNOWN(0x10F8)'
                r0 = move-result
                com.hkmc.micom.protocol.cluster.UNIClusterProtocol$TE_RX_IL[] r0 = (com.hkmc.micom.protocol.cluster.UNIClusterProtocol.TE_RX_IL[]) r0
                return r0
            */
            throw new UnsupportedOperationException("Method not decompiled: com.hkmc.micom.protocol.cluster.UNIClusterProtocol.TE_RX_IL.values():com.hkmc.micom.protocol.cluster.UNIClusterProtocol$TE_RX_IL[]");
        }

        public static TE_RX_IL valueOf(String name) {
            return (TE_RX_IL) Enum.valueOf(TE_RX_IL.class, name);
        }
    }

    @Override // com.hkmc.micom.protocol.CLUSTER
    public String getKey(int value) {
        return TE_RX_IL.getKey(value);
    }

    @Override // com.hkmc.micom.protocol.CLUSTER
    public int getRXValue(String key) {
        if (key != null) {
            return TE_RX_IL.getValue(key);
        }
        return -1;
    }
}
