package com.ironarpit.idstudio;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(IDStudioCentralControlPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
