package io.cando.companion;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(PaakBackgroundPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
