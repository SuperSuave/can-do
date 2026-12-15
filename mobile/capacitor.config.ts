import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'io.cando.companion',
  appName: 'CAN Do',
  webDir: 'dist',
  server: {
    // Allow plain HTTP requests to local ESP32 LAN IPs (e.g. http://192.168.1.42/api/preferences)
    androidScheme: 'http',
  },
  plugins: {
    BluetoothLe: {
      displayStrings: {
        scanning: 'Scanning for CAN Do...',
        cancel: 'Cancel',
        availableDevices: 'Nearby CAN Do Modules',
        noDeviceFound: 'No CAN Do module found',
      },
    },
  },
};

export default config;
