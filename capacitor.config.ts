import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.connect.university",
  appName: "CONNECT",
  webDir: "out",
  server: {
    url: "https://connect-app-woad.vercel.app",
    cleartext: false,
  },
};

export default config;