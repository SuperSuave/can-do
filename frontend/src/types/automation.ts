import { CommandRole, CommandOption, ByteMap } from './catalog';

export type ExecutionMode =
  | 'one_shot'
  | 'toggle'
  | 'continuous_hold'
  | 'on_change'
  | 'poll_verify';

export type TriggerCombineMode = 'any' | 'all' | 'sequence';

export interface AutomationTrigger {
  id: string;
  _clientId?: string;
  source: 'preset' | 'can' | 'time' | 'voltage' | 'mqtt' | 'ble' | 'wifi' | 'location';
  type?: 'byte_transition' | 'time_schedule' | 'can_rx' | 'mqtt' | 'ble_button' | 'ble_key' | 'paak' | 'ble_paak' | 'wifi' | 'wifi_event' | 'device_event' | 'location' | string;
  can_id?: string;
  bus?: number;
  click_count?: number; // 1 = single, 2 = double, 3 = triple
  mitm_block?: boolean; // Block matching vehicle->module CAN frame on MITM bridge while rule is enabled
  for_sec?: number;
  for_ms?: number;
  byte_index?: number;
  byte?: string;
  mask?: string;
  from?: string;
  to?: string;
  from_value?: number;
  to_value?: number;
  operator?: string;
  value?: string;
  evaluate?: {
    byte: string;
    byte_index?: number;
    mask?: string | ByteMap;
    operator: string;
    value: string;
  };
  from_payload?: string | ByteMap;
  to_payload?: string | ByteMap;
  match_payload?: string | ByteMap;
  match?: ByteMap;
  source_command_id?: string;
  target_entity_id?: string;
  source_command_name?: string;
  option_label?: string;
  time?: string;
  days?: string[];
  interval_sec?: number;
  voltage_val?: string;
  voltage_dir?: 'above' | 'below';
  expression?: string;
  mqtt_topic?: string;
  mqtt_payload?: string;
  // Bluetooth BLE trigger fields
  ble_event?: 'button' | 'connected' | 'disconnected' | 'proximity' | 'enter' | 'exit' | 'present' | 'away' | string;
  ble_button?: string; // e.g. "volume_up", "mute+volume_down", "any", etc.
  ble_action?: 'press' | 'tap' | 'release' | 'hold' | 'any' | string;
  ble_device?: string; // optional device name or address filter
  beacon_uuid?: string; // optional iBeacon UUID or beacon MAC filter
  beacon_major?: number;
  beacon_minor?: number;
  // Wi-Fi / Device trigger fields
  wifi_event?: 'wifi_connected' | 'wifi_disconnected' | 'ap_client_connected' | 'ap_client_disconnected' | string;
  device_property?: string;
  command_name?: string;
  name?: string;
  ssid?: string;
  client_mac?: string;
  target_rssi?: number;
  // Phone location geofence fields
  location_event?: 'enter' | 'exit' | string;
  lat?: number;
  lon?: number;
  radius_m?: number;
}

export interface AutomationCondition {
  id: string;
  _clientId?: string;
  type?: 'can_state' | 'byte_value' | 'time_condition' | 'time' | 'param_range' | 'voltage' | 'and' | 'or' | 'not' | 'and_group' | 'or_group' | 'not_group' | 'triggered_by' | 'trigger' | 'device_state' | 'wifi' | 'wifi_condition' | 'ble_button' | 'ble_key' | 'ble_device' | 'ble_beacon' | 'beacon' | 'ble_presence' | 'paak' | 'ble_paak' | 'ble' | 'location';
  logic?: 'and' | 'or' | 'not' | 'leaf';
  trigger_id?: string;
  can_id?: string;
  bus?: number;
  byte?: string;
  mask?: string | ByteMap;
  operator?: string;
  value?: string;
  match_payload?: string | ByteMap;
  match?: ByteMap;
  byte_index?: number;
  evaluate?: {
    byte: string;
    byte_index?: number;
    mask?: string | ByteMap;
    operator: string;
    value: string;
  };
  invert?: boolean;
  expression?: string;
  source_command_id?: string;
  source_command_name?: string;
  option_label?: string;
  selected_options?: string[];
  preset_name?: string;
  days?: string[];
  start_time?: string;
  end_time?: string;
  voltage_val?: string;
  voltage_dir?: 'above' | 'below';
  conditions?: AutomationCondition[];
  and?: AutomationCondition[];
  or?: AutomationCondition[];
  not?: AutomationCondition[] | AutomationCondition;
  // ESP32 Device / Wi-Fi evaluation fields
  device_property?: 'wifi_ssid' | 'wifi_connected' | 'wifi_mode' | 'ap_client_connected' | 'ap_client_rssi' | 'ble_connected' | 'ble_rssi' | 'beacon_present' | 'beacon_rssi' | 'present' | 'away' | 'near' | 'paak_near' | 'paak_away' | string;
  target_string?: string;
  target_bool?: boolean;
  target_rssi?: number;
  ssid?: string;
  client_mac?: string;
  // Bluetooth BLE evaluation fields
  ble_button?: string; // e.g. "volume_up", "mute+volume_down"
  ble_action?: 'press' | 'tap' | 'release' | 'hold' | 'any' | string;
  ble_device?: string; // optional device name or address filter
  beacon_uuid?: string; // optional iBeacon UUID or beacon MAC filter
  beacon_major?: number;
  beacon_minor?: number;
  // Phone location geofence fields
  lat?: number;
  lon?: number;
  radius_m?: number;
  // Sustained state duration (0 or omitted = immediate)
  for_sec?: number;
  for_ms?: number;
}

export interface ChoiceBranch {
  _clientId?: string;
  label?: string; // Friendly custom branch name (e.g., "Low Heat ➔ Med Heat")
  conditions: AutomationCondition[];
  sequence: AutomationAction[];
}

export type AutomationActionChoice = ChoiceBranch;

export interface CycleEntityAction {
  id?: string;
  _clientId?: string;
  type: 'cycle_entity';
  entity_id: string;
  states: string[];
  direction?: 'forward' | 'reverse' | 'ping_pong';
  wrap?: boolean;
  fallback_state?: string;
  show_popup?: boolean;
  popup_prefix?: string;
}

export type ClipboardBlockType = 'action' | 'condition' | 'branch' | 'choice_branch' | 'trigger';

export interface AutomationClipboardItem {
  type: ClipboardBlockType;
  payload: any;
  data?: any;
  label: string;
  timestamp?: number;
  copiedAt?: number;
}

export interface AutomationActionStep {
  type?: 'transmit_frame' | 'delay' | string;
  can_id?: string;
  action_can_id?: string;
  bus?: number;
  payload?: string | ByteMap;
  repeat?: number;
  delay_ms?: number;
  dwell_ms?: number;
  ms?: number;
}

export type PopupLevel = 'none' | 'info' | 'warning' | 'error' | 'critical';
export type PopupStyle = 'media' | 'call_incoming' | 'call_active' | 'call_outgoing';

export interface AutomationAction {
  id: string;
  _clientId?: string;
  type: 'can_tx' | 'transmit' | 'entity_command' | 'delay' | 'precondition' | 'climate_target' | 'hud_nav' | 'webhook' | 'choose' | 'if_then' | 'track_popup' | 'popup' | 'repeat_until' | 'wait_for' | 'cycle_entity' | string;
  level?: PopupLevel;
  style?: PopupStyle;
  text?: string;
  message?: string;
  popup_message?: string;
  popup_text?: string;
  subtitle?: string;
  target_temp_c?: number;
  target_c?: number;
  defrost?: boolean;
  duration_minutes?: number;
  zone?: 'driver' | 'passenger';
  sync_on?: boolean;
  driver_only?: boolean;
  monitor_0x38?: boolean;
  trigger_id?: string;
  can_id?: string;
  bus?: number;
  entity_id?: string;
  target_command_id?: string;
  command?: string;
  payload?: string | ByteMap;
  to_payload?: string | ByteMap;
  repeat?: number;
  delay_ms?: number;
  ms?: number;
  steps?: AutomationActionStep[];
  precon_mode?: 'persistent' | 'continuous' | 'once' | 'cancel' | string;
  precon_action?: 'start' | 'stop' | 'toggle' | string;
  precon_press?: 'short' | 'long';
  source_command_id?: string;
  source_command_name?: string;
  option_label?: string;
  // For cycle_entity
  states?: string[];
  direction?: 'forward' | 'reverse' | 'ping_pong' | number;
  wrap?: boolean;
  fallback_state?: string;
  show_popup?: boolean;
  popup_prefix?: string;
  webhook_url?: string;
  webhook_method?: 'GET' | 'POST';

  // For hud_nav
  nav_action?: 'update' | 'clear' | string;
  action?: string;
  icon?: number;
  direction_deg?: number;
  heading?: number;
  distance_meters?: number;
  distance?: number;
  bars?: number;
  speed_limit?: number;
  camera_alert?: boolean;
  warning_zone?: number;
  curve_warning?: number;
  warn_distance_meters?: number;
  street?: string;
  num_lanes?: number;
  lanes?: number;
  lane_directions?: number[];
  lane_recommended?: number[];
  lane_highlights?: number[];

  // For if_then
  conditions?: AutomationCondition[];
  then?: AutomationAction[];
  else?: AutomationAction[];

  // For choose
  choices?: AutomationActionChoice[];
  default?: AutomationAction[];

  // For repeat_until / wait_for
  interval_ms?: number;
  timeout_ms?: number;
  condition?: AutomationCondition;
  sequence?: AutomationAction[];
}

export interface AutomationRule {
  id: string;
  name: string;
  enabled: boolean;
  ha_expose: boolean;
  hold_beep?: boolean;
  ha_icon: string;
  exec_mode: ExecutionMode;
  trigger_mode?: TriggerCombineMode;
  trigger_window_ms?: number;
  cooldown_ms: number;
  timeout_reset_ms?: number;
  reset_can_id?: string;
  verify_can_id?: string;
  verify_payload?: string;
  auto_revert_sec?: number;
  triggers: AutomationTrigger[];
  conditions: AutomationCondition[];
  actions: AutomationAction[];
  off_actions?: AutomationAction[];
  description?: string;
  category?: string;
  tags?: string[];
  contributor?: {
    name?: string;
    github?: string;
    notes?: string;
  };
}

export interface AutomationSettings {
  vehicle_model?: string;
  unit_system?: 'imperial' | 'metric';
  can_do_version?: string;
  capture_mode?: 'auto' | 'paused' | 'disabled';
  ntp_server?: string;
  timezone?: string;
}

export interface CandoRulesExport {
  settings: AutomationSettings;
  rules: AutomationRule[];
}
