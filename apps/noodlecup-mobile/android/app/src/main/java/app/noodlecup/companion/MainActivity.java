package app.noodlecup.companion;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Must run BEFORE super.onCreate so the plugin is registered with the bridge.
        registerPlugin(KeystoreStoragePlugin.class);
        super.onCreate(savedInstanceState);
    }
}
