import { createContext, useContext } from 'react';

/**
 * Controls whether AutomationBuilder child editors (BLE status selects, live
 * BLE button learn, relay readiness store) may open LAN HTTP/WebSocket requests
 * to the ESP32. Defaults to `true` for the web UI; set to `false` when hosted
 * inside the mobile app over Remote MQTT or Offline Drafts mode.
 */
export const AutomationLanContext = createContext<boolean>(true);

export function useAutomationLanEnabled(): boolean {
  return useContext(AutomationLanContext);
}
