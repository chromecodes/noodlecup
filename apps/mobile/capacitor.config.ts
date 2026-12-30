import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "app.noodlecup.mobile",
  appName: "Noodlecup",
  webDir: "../console/dist",
  backgroundColor: "#09090b",
  server: {
    androidScheme: "https",
  },
  android: {
    allowMixedContent: false,
    backgroundColor: "#09090b",
  },
};

export default config;
