/**
 * MeshCore Repeater Card for Home Assistant
 *
 * Companion to meshcore-chat-card.js — shows live stats and time-series
 * sparklines for a single MeshCore repeater (battery, RSSI, SNR, airtime,
 * message counts, queue length, etc.). Auto-discovers repeaters from the
 * `sensor.meshcore_<pubkey10>_*` entities created by the meshcore-ha
 * integration.
 *
 * Shipped with the "MeshCore Companion Cards" integration
 * (custom_components/meshcore_cards), which serves this file and loads it in
 * the frontend — no dashboard resource needs to be added.
 *
 * Card YAML config (everything optional except a repeater selector):
 *   type: custom:meshcore-repeater-card
 *   repeater: b8f68f1234        # 10-hex pubkey prefix used in entity IDs
 *                                 # OR friendly name. Omitted → first one found.
 *   title: ""                    # optional override (default: repeater name)
 *   hours: 24                    # history window for charts (default 24)
 *   charts:                      # optional list — defaults below
 *     - battery_percentage
 *     - last_rssi
 *     - last_snr
 *     - airtime
 *     - tx_queue_len
 *     - noise_floor
 *     - temperature             # telemetry sensor (ch<N>_temperature), if any
 *                               # (all metric keys are listed in the README)
 *
 *   stats:                       # optional override of stat-tile order
 *     - battery_percentage
 *     - bat
 *     - uptime
 *     - last_rssi
 *     - last_snr
 *     - tx_queue_len
 *
 *   entry_id: ""               # MeshCore config-entry ID — needed only for the
 *                                 # CLI Console if auto-detection fails. Find it
 *                                 # in Settings → Devices & services → MeshCore →
 *                                 # click the integration → copy the ID from the
 *                                 # URL: /config/integrations/integration/meshcore#<ID>
 *   login_password: ""         # Admin password for send_login (leave blank if none)
 *
 * Visual editor: configurable through the Lovelace UI editor as
 * `meshcore-repeater-card`.
 */

// Wait for Home Assistant before defining anything. The integration loads
// this file as an "extra module", which races the frontend's own bundle. That
// bundle installs a scoped custom-element-registry polyfill; an element
// registered before it is invisible to the polyfilled customElements.get(),
// so the dashboard reports "Custom element doesn't exist". The root
// <home-assistant> element is only defined once the polyfill is in place.
if (!customElements.get("home-assistant")) {
  await Promise.race([
    customElements.whenDefined("home-assistant"),
    new Promise((resolve) => setTimeout(resolve, 30000)),
  ]);
}

// The ?v= of this file also busts the cache of the shared module.
const {
  CONSOLE_STYLE,
  NATIVE_STYLE,
  NativeCardEditor,
  button,
  commandList,
  field,
  hydrate,
  iconButton,
  loadNative,
  notify,
  onCommandPick,
  onTab,
  renderConsoleEntries,
  setField,
  tabs,
} = await import(
  new URL(`meshcore-native.js${new URL(import.meta.url).search}`, import.meta.url)
);

const REPEATER_CARD_VERSION = "1.2.0";
console.info(
  `%c MESHCORE-REPEATER-CARD %c v${REPEATER_CARD_VERSION} `,
  "color:#fff;background:#1976d2;font-weight:700;padding:2px 4px;border-radius:3px 0 0 3px",
  "color:#1976d2;background:#e3f2fd;font-weight:700;padding:2px 4px;border-radius:0 3px 3px 0",
);

const esc = (s) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const STAT_META = {
  battery_percentage: { label: "Battery", unit: "%", icon: "🔋" },
  bat: { label: "Voltage", unit: "V", icon: "🔋" },
  uptime: { label: "Uptime", unit: "", icon: "⏱" },
  airtime: { label: "Airtime", unit: "min", icon: "📡" },
  last_rssi: { label: "RSSI", unit: "dBm", icon: "📶" },
  last_snr: { label: "SNR", unit: "dB", icon: "📶" },
  tx_queue_len: { label: "TX queue", unit: "", icon: "📥" },
  noise_floor: { label: "Noise floor", unit: "dBm", icon: "🌊" },
  nb_sent: { label: "Packets sent", unit: "", icon: "↑" },
  nb_recv: { label: "Packets recv", unit: "", icon: "↓" },
  sent_flood: { label: "Flood sent", unit: "", icon: "↑" },
  sent_direct: { label: "Direct sent", unit: "", icon: "↑" },
  recv_flood: { label: "Flood recv", unit: "", icon: "↓" },
  recv_direct: { label: "Direct recv", unit: "", icon: "↓" },
  full_evts: { label: "Error flags", unit: "", icon: "⚠" },
  direct_dups: { label: "Direct dups", unit: "", icon: "♻" },
  flood_dups: { label: "Flood dups", unit: "", icon: "♻" },
  recv_errors: { label: "Receive errors", unit: "", icon: "⚠" },
  rx_airtime: { label: "RX airtime", unit: "min", icon: "📡" },
  airtime_utilization: { label: "TX utilization", unit: "%", icon: "📡" },
  rx_airtime_utilization: { label: "RX utilization", unit: "%", icon: "📡" },
  nb_sent_rate: { label: "Sent rate", unit: "msg/min", icon: "↑" },
  nb_recv_rate: { label: "Recv rate", unit: "msg/min", icon: "↓" },
  sent_flood_rate: { label: "Flood sent rate", unit: "msg/min", icon: "↑" },
  sent_direct_rate: { label: "Direct sent rate", unit: "msg/min", icon: "↑" },
  recv_flood_rate: { label: "Flood recv rate", unit: "msg/min", icon: "↓" },
  recv_direct_rate: { label: "Direct recv rate", unit: "msg/min", icon: "↓" },
  direct_dups_rate: { label: "Direct dups rate", unit: "msg/min", icon: "♻" },
  flood_dups_rate: { label: "Flood dups rate", unit: "msg/min", icon: "♻" },
  recv_errors_rate: { label: "Recv error rate", unit: "msg/min", icon: "⚠" },
  out_path_len: { label: "Path length", unit: "hops", icon: "🧭" },
  request_successes: { label: "Requests OK", unit: "", icon: "✓" },
  request_failures: { label: "Requests failed", unit: "", icon: "✕" },
  // Telemetry sensors, named `ch<N>_<type>` by meshcore-ha.
  temperature: { label: "Temperature", unit: "°C", icon: "🌡" },
  humidity: { label: "Humidity", unit: "%", icon: "💧" },
  barometer: { label: "Pressure", unit: "hPa", icon: "🌬" },
  illuminance: { label: "Illuminance", unit: "lx", icon: "☀" },
  voltage: { label: "Sensor voltage", unit: "V", icon: "⚡" },
  current: { label: "Current", unit: "mA", icon: "⚡" },
  power: { label: "Power", unit: "W", icon: "⚡" },
};

const TELEMETRY_KEYS = [
  "temperature",
  "humidity",
  "barometer",
  "illuminance",
  "voltage",
  "current",
  "power",
];

// Metrics meshcore-ha also creates for tracked clients and other nodes, so
// they do not prove that a device is a repeater.
const SHARED_KEYS = new Set([
  ...TELEMETRY_KEYS,
  "out_path_len",
  "request_successes",
  "request_failures",
]);

// Bits of the repeater's latching error flags; only a reboot clears them.
const ERROR_FLAGS = [
  [1, "Packet pool full"],
  [2, "CAD timeout"],
  [4, "RX start timeout"],
];

const DEFAULT_STAT_KEYS = [
  "battery_percentage",
  "bat",
  "uptime",
  "last_rssi",
  "last_snr",
  "tx_queue_len",
];

const DEFAULT_CHART_KEYS = [
  "battery_percentage",
  "last_rssi",
  "last_snr",
  "airtime",
];

const STYLE = `
  :host {
    --bg: var(--card-background-color);
    --bg2: var(--secondary-background-color);
    --border: var(--divider-color);
    --text: var(--primary-text-color);
    --text2: var(--secondary-text-color);
    --text3: var(--secondary-text-color);
    --accent: var(--primary-color);
    --online: var(--success-color);
    --offline: var(--disabled-text-color);
    --warn: var(--warning-color);
    --danger: var(--error-color);
    font-family: var(--ha-font-family-body, Roboto, sans-serif);
    display: block;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }

  .card { overflow: hidden; }

  .header {
    display: flex; align-items: center; gap: 12px;
    padding: 14px 16px;
    border-bottom: 1px solid var(--border);
  }
  .icon {
    width: 40px; height: 40px;
    border-radius: 50%;
    background: color-mix(in srgb, var(--primary-color) 15%, transparent);
    color: var(--accent);
    display: flex; align-items: center; justify-content: center;
    font-size: 18px; font-weight: 800;
    flex-shrink: 0;
    position: relative;
  }
  .icon .dot {
    position: absolute;
    bottom: 0; right: 0;
    width: 12px; height: 12px;
    border-radius: 50%;
    background: var(--offline);
    border: 2px solid var(--bg);
  }
  .icon .dot.online { background: var(--online); }
  .meta { flex: 1; min-width: 0; }
  .meta .name {
    color: var(--text); font-size: 15px; font-weight: var(--ha-font-weight-medium, 500);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .meta .sub {
    color: var(--text3); font-size: var(--ha-font-size-s, 12px); margin-top: 2px;
    font-family: var(--ha-font-family-code, monospace);
  }
  .selector {
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 6px;
    color: var(--text);
    font-size: var(--ha-font-size-s, 12px);
    font-family: inherit;
    padding: 5px 8px;
    cursor: pointer;
    outline: none;
  }
  .selector:focus { border-color: var(--accent); }

  /* Stats grid */
  .stats {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(110px, 1fr));
    gap: 8px;
    padding: 12px;
  }
  .stat {
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 8px 10px;
    display: flex; flex-direction: column; gap: 2px;
  }
  .stat .label {
    color: var(--text3);
    font-size: var(--ha-font-size-s, 12px);
    font-weight: var(--ha-font-weight-medium, 500);
    display: flex; align-items: center; gap: 4px;
  }
  .stat .value {
    color: var(--text);
    font-size: 18px;
    font-weight: var(--ha-font-weight-medium, 500);
    line-height: 1.1;
  }
  .stat .unit {
    color: var(--text3);
    font-size: var(--ha-font-size-s, 12px);
    font-weight: 500;
    margin-left: 2px;
  }
  .stat.unavail .value { color: var(--text3); }
  .stat.warn .value { color: var(--warn); }
  .stat.danger .value { color: var(--danger); }

  /* Charts */
  .charts {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
    gap: 8px;
    padding: 0 12px 12px;
  }
  .chart {
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 10px 12px;
  }
  .chart .head {
    display: flex; justify-content: space-between; align-items: baseline;
    margin-bottom: 6px;
  }
  .chart .head .label {
    color: var(--text2); font-size: var(--ha-font-size-s, 12px); font-weight: var(--ha-font-weight-medium, 500);
  }
  .chart .head .last {
    color: var(--text); font-size: var(--ha-font-size-m, 14px); font-weight: var(--ha-font-weight-medium, 500);
  }
  .chart { position: relative; }
  .chart svg { width: 100%; height: 60px; display: block; cursor: crosshair; }
  .chart .axis {
    display: flex; justify-content: space-between;
    color: var(--text3); font-size: var(--ha-font-size-s, 12px); margin-top: 3px;
  }
  .chart.empty {
    color: var(--text3); font-size: var(--ha-font-size-s, 12px);
    display: flex; align-items: center; justify-content: center;
    min-height: 84px;
  }
  .chart-tip {
    position: absolute;
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 4px 8px;
    font-size: var(--ha-font-size-s, 12px); font-weight: var(--ha-font-weight-medium, 500);
    color: var(--text);
    pointer-events: none;
    white-space: nowrap;
    z-index: 20;
    display: none;
    box-shadow: 0 2px 8px rgba(0,0,0,.4);
  }
  .chart-tip .tip-time { color: var(--text3); font-weight: 400; margin-left: 5px; font-size: var(--ha-font-size-s, 12px); }

  /* Empty + error states */
  .placeholder {
    padding: 28px 16px;
    text-align: center;
    color: var(--text3);
    font-size: var(--ha-font-size-m, 14px);
    line-height: 1.5;
  }
  .placeholder code {
    background: var(--bg2); padding: 1px 4px; border-radius: 3px;
    color: var(--text);
  }

  /* Neighbor map */
  .nbr-wrap {
    margin: 0 12px 12px;
    border: 1px solid var(--border);
    border-radius: 8px;
    overflow: hidden;
  }
  /* The firmware row ends in a line of its own */
  #firmware:not(:empty) + #neighbors > .nbr-wrap { margin-top: 12px; }
  .nbr-title {
    font-size: var(--ha-font-size-s, 12px); font-weight: var(--ha-font-weight-medium, 500);
    color: var(--text3);
    padding: 5px 10px 4px;
    border-bottom: 1px solid var(--border);
  }
  .nbr-map-container { height: 280px; position: relative; }
  /* Small markers, so they don't cover the labels on short lines */
  .nbr-map-container ha-map {
    display: block; height: 100%;
    --ha-marker-size: 28px; --ha-marker-font-size: 13px; --ha-marker-border-width: 2px;
  }
  .nbr-empty {
    padding: 14px; font-size: var(--ha-font-size-s, 12px); color: var(--text3);
    text-align: center; line-height: 1.6;
  }

  /* Tabs */
  .tabs {
    display: flex;
    border-bottom: 1px solid var(--border);
  }
  .tab-panel { display: none; }
  .tab-panel.active { display: block; }

  /* Console: command list beside the log, or above it on a narrow card */
  #console {
    container-type: inline-size;
  }
  .console-pane { display: flex; min-height: 480px; height: var(--console-height, 480px); }
  .console-pane > .cmd-list {
    flex: 0 0 230px; box-sizing: border-box;
    border-inline-end: 1px solid var(--border);
    scrollbar-width: thin;
  }
  .console-main { flex: 1; min-width: 0; min-height: 0; display: flex; flex-direction: column; }
  .console-head {
    display: flex; align-items: center; gap: 8px;
    padding: 4px 6px 4px 14px;
    border-bottom: 1px solid var(--border);
  }
  .console-head-info { flex: 1; min-width: 0; }
  .console-title { color: var(--text); font-weight: var(--ha-font-weight-medium, 500); }
  .console-count { color: var(--text3); font-size: var(--ha-font-size-s, 12px); }
  @container (max-width: 559px) {
    .console-pane { flex-direction: column; min-height: 560px; }
    .console-pane > .cmd-list {
      flex: 0 0 170px;
      border-inline-end: none; border-bottom: 1px solid var(--border);
    }
  }

  /* Firmware */
  .fw-row {
    display: flex; align-items: center; flex-wrap: wrap; gap: 8px;
    padding: 8px 16px;
    border-bottom: 1px solid var(--border);
    color: var(--text); font-size: var(--ha-font-size-s, 12px);
  }
  .fw-label { color: var(--text2); font-weight: var(--ha-font-weight-medium, 500); }
  .fw-row a, .fw-new { color: var(--accent); font-weight: var(--ha-font-weight-medium, 500); }

  /* Repeater settings */
  .rpt-actions {
    display: flex; flex-wrap: wrap; gap: 6px;
    padding: 8px 10px;
    border-bottom: 1px solid var(--border);
  }
  .rpt-form { padding: 8px 10px; display: flex; flex-direction: column; gap: 6px; }
  .rpt-row {
    display: flex; align-items: center; gap: 8px;
  }
  .rpt-section-head {
    font-size: var(--ha-font-size-s, 12px); font-weight: var(--ha-font-weight-medium, 500);
    color: var(--text3);
    padding: 6px 0 2px;
    margin-top: 2px;
    border-top: 1px solid var(--border);
  }
  .rpt-section-head:first-child { border-top: none; padding-top: 0; margin-top: 0; }


  /* ── Layout around Home Assistant's own elements ── */
  #rep-select { flex: 0 1 240px; }
  #fw-refresh { margin-inline-start: auto; }
  .rpt-row > ha-selector { flex: 1; }
  .rpt-section-head {
    color: var(--primary-text-color);
    font-size: var(--ha-font-size-l, 16px);
  }
`;

function fmtUptime(days) {
  if (days == null || isNaN(days)) return "—";
  const totalMin = Math.max(0, Math.round(days * 24 * 60));
  if (totalMin < 60) return `${totalMin}m`;
  const h = Math.floor(totalMin / 60);
  const rm = totalMin % 60;
  if (h < 24) return `${h}h ${rm}m`;
  const d = Math.floor(h / 24);
  const rh = h % 24;
  return `${d}d ${rh}h`;
}

// Telemetry sensors carry a channel prefix: `ch<N>_<type>_<safe_name>`.
const TELEMETRY_RE = new RegExp(
  `^ch\\d+_(${TELEMETRY_KEYS.join("|")})(?:_|$)`,
);

// Channel number of a telemetry entity ID (0 when it has no channel prefix).
const telemetryChannel = (eid) =>
  Number(eid.match(/^sensor\.meshcore_[a-f0-9]{10}_ch(\d+)_/i)?.[1] ?? 0);

// Map an entity-id slug (`<stat_key>_<safe_name>`) to a known metric. The
// longest key wins, so `airtime_utilization_…` is never taken for `airtime`.
function matchStatKey(slug) {
  const telemetry = slug.match(TELEMETRY_RE);
  if (telemetry) return telemetry[1];
  let best = null;
  for (const k of Object.keys(STAT_META)) {
    if (TELEMETRY_KEYS.includes(k)) continue;
    if (slug !== k && !slug.startsWith(k + "_")) continue;
    if (!best || k.length > best.length) best = k;
  }
  return best;
}

// Repeater entities are created as `sensor.meshcore_<pubkey10>_<key>_<safename>`,
// attached to a per-repeater device. Scan the states for the prefix and group
// by the 10-hex pubkey segment.
function discoverRepeaters(states) {
  const groups = new Map(); // pubkey10 → { sensorEntries:{key:eid}, name }
  for (const id of Object.keys(states)) {
    const m = id.match(/^sensor\.meshcore_([a-f0-9]{10})_([a-z0-9_]+)$/i);
    if (!m) continue;
    const statKey = matchStatKey(m[2]);
    if (!statKey) continue;
    const pubkey10 = m[1].toLowerCase();
    let entry = groups.get(pubkey10);
    if (!entry) {
      entry = {
        pubkey10,
        sensorEntries: {},
        name: "",
        isRepeater: false,
        online: null,
        online_entity: null,
      };
      groups.set(pubkey10, entry);
    }
    // Prefer the lowest telemetry channel, then the canonical entity_id
    // (longest match) per stat key.
    const prev = entry.sensorEntries[statKey];
    const chDiff = prev ? telemetryChannel(id) - telemetryChannel(prev) : 0;
    if (!prev || chDiff < 0 || (chDiff === 0 && id.length > prev.length))
      entry.sensorEntries[statKey] = id;
    // Pull the repeater name from the friendly_name's device prefix
    // ("MeshCore Repeater: NAME (xxxxxx) <Stat>").
    const nameMatch = (states[id]?.attributes?.friendly_name || "").match(
      /MeshCore Repeater:\s*(.+?)\s*\([a-f0-9]{1,12}\)/i,
    );
    if (nameMatch) entry.name = nameMatch[1].trim();
    if (nameMatch || !SHARED_KEYS.has(statKey)) entry.isRepeater = true;
  }

  // Pull online status from the binary sensor (device-online) per repeater.
  for (const id of Object.keys(states)) {
    const m = id.match(/^binary_sensor\.meshcore_([a-f0-9]{10})_online_/i);
    const entry = m && groups.get(m[1].toLowerCase());
    if (!entry) continue;
    entry.online_entity = id;
    entry.online = states[id].state === "on";
  }

  // Online first, then by name.
  return Array.from(groups.values())
    .filter((g) => g.isRepeater)
    .map((g) => ({ ...g, name: g.name || `Repeater ${g.pubkey10.slice(0, 6)}` }))
    .sort((a, b) => {
      if (a.online !== b.online) return a.online ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
}

// Quote one argument for the integration's shell-style command parser.
const quoteArg = (v) =>
  `"${String(v ?? "").replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

// Commands whose argument is a secret: kept out of the log and the history.
const SECRET_CMD =
  /^\s*(password|set\s+(?:guest\.password|ro\.password|prv\.key|bridge\.secret))\s+\S/i;

// Commands a repeater accepts over the mesh (the serial-only ones are left out).
const REPEATER_COMMANDS = [
  { sig: "ver", desc: "Show firmware version" },
  { sig: "board", desc: "Show hardware" },
  { sig: "clock", desc: "Show date and time" },
  { sig: "clock sync", desc: "Set the clock to the current time" },
  { sig: "advert", desc: "Announce to the whole mesh" },
  { sig: "advert.zerohop", desc: "Announce to nodes in direct range" },
  { sig: "neighbors", desc: "List repeaters heard directly" },
  { sig: "discover.neighbors", desc: "Ask nearby repeaters to respond" },
  { sig: "neighbor.remove <pubkey_prefix>", desc: "Remove a neighbor" },
  { sig: "get name", desc: "Show node name" },
  { sig: "set name <name>", desc: "Set node name" },
  { sig: "get public.key", desc: "Show public key" },
  { sig: "get owner.info", desc: "Show owner info" },
  { sig: "set owner.info <text>", desc: "Set owner info" },
  { sig: "get radio", desc: "Show frequency, bandwidth, SF and CR" },
  { sig: "set radio <freq>,<bw>,<sf>,<cr>", desc: "Set radio, applied after a reboot" },
  { sig: "tempradio <freq>,<bw>,<sf>,<cr>,<minutes>", desc: "Change radio for a while" },
  { sig: "get tx", desc: "Show TX power" },
  { sig: "set tx <dbm>", desc: "Set TX power" },
  { sig: "get dutycycle", desc: "Show duty cycle limit" },
  { sig: "set dutycycle <1-100>", desc: "Set duty cycle limit in percent" },
  { sig: "get repeat", desc: "Show whether it repeats" },
  { sig: "set repeat <on|off>", desc: "Turn repeating on or off" },
  { sig: "get flood.max", desc: "Show flood hop limit" },
  { sig: "set flood.max <0-64>", desc: "Set flood hop limit" },
  { sig: "get loop.detect", desc: "Show loop detection" },
  { sig: "set loop.detect <off|minimal|moderate|strict>", desc: "Set loop detection" },
  { sig: "get advert.interval", desc: "Show zero-hop advert interval" },
  { sig: "set advert.interval <minutes>", desc: "Set zero-hop advert interval" },
  { sig: "get flood.advert.interval", desc: "Show flood advert interval" },
  { sig: "set flood.advert.interval <hours>", desc: "Set flood advert interval" },
  { sig: "region", desc: "Show regions" },
  { sig: "region allowf <name>", desc: "Allow flooding for a region" },
  { sig: "region denyf <name>", desc: "Block flooding for a region" },
  { sig: "region save", desc: "Save region changes" },
  { sig: "setperm <pubkey> <permissions>", desc: "Set a companion's permissions" },
  { sig: "password <new_password>", desc: "Change admin password" },
  { sig: "powersaving", desc: "Show power saving, add on or off to set" },
  { sig: "gps", desc: "Show GPS state" },
  { sig: "clear stats", desc: "Reset statistics counters" },
  { sig: "clkreboot", desc: "Reset clock to May 2024 and reboot" },
  { sig: "reboot", desc: "Restart the repeater" },
];

// These restart or stop the repeater before it could reply.
const NO_REPLY_CMD = /^\s*(reboot|clkreboot|poweroff|shutdown)\b/i;

const REPLY_TIMEOUT = 30000;

const ON_OFF = ["on", "off"];

// `unit` is the entity's own unit_of_measurement; used for telemetry, which HA
// may report in other units (°F, inHg, A).
function pickFmt(key, val, unit) {
  if (val == null || val === "" || val === "unavailable" || val === "unknown") {
    return { value: "—", unit: "", cls: "unavail" };
  }
  const meta = STAT_META[key] || { label: key, unit: "" };
  let v = val;
  let cls = "";

  if (key === "uptime")
    return { value: fmtUptime(parseFloat(v)), unit: "", cls };
  if (key === "battery_percentage") {
    const n = parseFloat(v);
    cls = n <= 15 ? "danger" : n <= 30 ? "warn" : "";
    return { value: n.toFixed(0), unit: meta.unit, cls };
  }
  if (key === "bat") {
    return { value: parseFloat(v).toFixed(2), unit: meta.unit, cls };
  }
  if (key === "last_rssi") {
    const n = parseFloat(v);
    cls = n < -110 ? "danger" : n < -100 ? "warn" : "";
    return { value: n.toFixed(0), unit: meta.unit, cls };
  }
  if (key === "last_snr") {
    const n = parseFloat(v);
    cls = n < -5 ? "danger" : n < 0 ? "warn" : "";
    return { value: n.toFixed(1), unit: meta.unit, cls };
  }
  if (key === "noise_floor") {
    return { value: parseFloat(v).toFixed(0), unit: meta.unit, cls };
  }
  if (key === "full_evts") {
    const bits = parseInt(v, 10);
    if (!bits) return { value: isNaN(bits) ? String(v) : "None", unit: "", cls };
    const names = ERROR_FLAGS.filter(([b]) => bits & b).map(([, n]) => n);
    return { value: names.join(", ") || String(v), unit: "", cls: "warn" };
  }
  if (TELEMETRY_KEYS.includes(key)) {
    const digits = key === "voltage" ? 2 : 1;
    return {
      value: parseFloat(v).toFixed(digits),
      unit: unit || meta.unit,
      cls,
    };
  }
  if (key.endsWith("_rate") || key.endsWith("airtime_utilization")) {
    return { value: parseFloat(v).toFixed(1), unit: meta.unit, cls };
  }
  if (key === "airtime" || key === "rx_airtime") {
    return { value: parseFloat(v).toFixed(1), unit: meta.unit, cls };
  }
  // Counters / queue / generic
  const n = Number(v);
  if (!isNaN(n)) v = n.toLocaleString();
  return { value: String(v), unit: meta.unit, cls };
}

class MeshcoreRepeaterCard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._hass = null;
    this._config = {};
    this._repeaters = []; // [{pubkey10, name, online, sensorEntries:{key:entity_id}, online_entity}]
    this._selectedPubkey = null;
    this._history = {}; // { entity_id: [{ts, v}] }
    this._historyLoadedFor = null; // pubkey10 we loaded for
    this._historyInProgress = false;
    this._refreshTimer = null;
    this._consoleLog = []; // see renderConsoleEntries()
    this._consoleFor = null; // pubkey10 the log belongs to
    this._activeTab = "info";
    this._consoleUnsub = null;
    this._historyIdx = -1;
    try {
      const saved = localStorage.getItem("meshcore_rpt_cmd_history");
      this._consoleHistory = (saved ? JSON.parse(saved) : []).filter(
        (c) => !SECRET_CMD.test(c),
      );
    } catch {
      this._consoleHistory = [];
    }
    // Commands awaiting their reply: [{ entry, keys, toast, timer }].
    this._awaiting = [];
    // Repeater session we are logged in to, so that not every command spends
    // mesh traffic on a login. Forgotten when a command gets no reply.
    this._loginKey = null;
    this._firmwareBusy = null;
    this._onResize = () => this._fitConsole();
  }

  connectedCallback() {
    // Put back what disconnectedCallback() took down; HA reuses its views.
    if (!this._hass) return;
    this._subscribeConsole();
    this._watchConsoleSize();
    this._refreshTimer ??= setInterval(
      () => this._loadHistory(true),
      5 * 60 * 1000,
    );
  }

  setConfig(config) {
    this._config = {
      repeater: config?.repeater || null,
      title: config?.title || "",
      hours: Math.max(1, Math.min(720, Number(config?.hours) || 24)),
      charts:
        Array.isArray(config?.charts) && config.charts.length
          ? config.charts.slice()
          : DEFAULT_CHART_KEYS.slice(),
      stats:
        Array.isArray(config?.stats) && config.stats.length
          ? config.stats.slice()
          : DEFAULT_STAT_KEYS.slice(),
      entry_id: config?.entry_id || null,
      login_password: config?.login_password ?? "",
    };
    if (this._config.repeater)
      this._selectedPubkey = String(this._config.repeater).toLowerCase();
    this._render();
  }

  set hass(hass) {
    const first = !this._hass;
    this._hass = hass;
    this._discover();
    if (first) {
      loadNative().then((redraw) => redraw && this._render());
      this._render();
      // Refresh history every 5 minutes; live values come from hass.states.
      this._refreshTimer ??= setInterval(
        () => this._loadHistory(true),
        5 * 60 * 1000,
      );
      // Defer history fetch slightly to let the rest of the dashboard load.
      setTimeout(() => this._loadHistory(false), 200);
      this._subscribeConsole();
    } else {
      this._renderStats();
      this._renderFirmware();
      this._renderHeader();
      this._renderNeighborMap();
    }
  }

  disconnectedCallback() {
    if (this._refreshTimer) {
      clearInterval(this._refreshTimer);
      this._refreshTimer = null;
    }
    if (this._consoleUnsub) {
      this._consoleUnsub();
      this._consoleUnsub = null;
    }
    this._sizeObserver?.disconnect();
    window.removeEventListener("resize", this._onResize);
    for (const w of this._awaiting.splice(0)) clearTimeout(w.timer);
    this._loginKey = null;
  }

  // ── Discovery ─────────────────────────────────────────────────────
  _discover() {
    if (!this._hass?.states) return;
    const list = discoverRepeaters(this._hass.states);
    this._repeaters = list;

    // Pick a default selection if needed.
    if (this._selectedPubkey) {
      // Allow selecting by pubkey prefix OR by friendly name match.
      const want = this._selectedPubkey;
      const found = list.find(
        (r) =>
          r.pubkey10.startsWith(want) ||
          want.startsWith(r.pubkey10) ||
          r.name.toLowerCase() === want.toLowerCase(),
      );
      if (found) this._selectedPubkey = found.pubkey10;
      else if (!list.find((r) => r.pubkey10 === this._selectedPubkey)) {
        this._selectedPubkey = list[0]?.pubkey10 || null;
      }
    } else if (list.length) {
      this._selectedPubkey = list[0].pubkey10;
    }
  }

  _selected() {
    if (!this._selectedPubkey) return null;
    return (
      this._repeaters.find((r) => r.pubkey10 === this._selectedPubkey) || null
    );
  }

  // ── History ───────────────────────────────────────────────────────
  async _loadHistory(refresh) {
    const r = this._selected();
    if (!r || !this._hass) return;
    if (this._historyInProgress) return;
    if (!refresh && this._historyLoadedFor === r.pubkey10) return;
    this._historyInProgress = true;

    const entityIds = this._config.charts
      .map((k) => r.sensorEntries[k])
      .filter(Boolean);
    if (!entityIds.length) {
      this._historyInProgress = false;
      this._renderCharts();
      return;
    }

    const start = new Date(
      Date.now() - this._config.hours * 3600 * 1000,
    ).toISOString();
    try {
      // history/history_during_period: returns
      //   { "<entity_id>": [{s: state, lu: epoch_seconds}, ...] }
      // with minimal_response/no_attributes set.
      const resp = await this._hass.callWS({
        type: "history/history_during_period",
        start_time: start,
        entity_ids: entityIds,
        minimal_response: true,
        no_attributes: true,
        significant_changes_only: false,
      });
      const next = {};
      for (const eid of entityIds) {
        const series = resp?.[eid];
        if (!Array.isArray(series)) {
          next[eid] = [];
          continue;
        }
        const points = [];
        for (const p of series) {
          const v = p.s ?? p.state;
          const ts =
            (p.lu ?? p.last_updated_ts) * 1000 ||
            Date.parse(p.last_updated || "");
          if (!isFinite(ts)) continue;
          if (v == null || v === "" || v === "unavailable" || v === "unknown")
            continue;
          const num = parseFloat(v);
          if (!isFinite(num)) continue;
          points.push({ ts, v: num });
        }
        next[eid] = points;
      }
      this._history = next;
      this._historyLoadedFor = r.pubkey10;
    } catch (err) {
      console.warn("meshcore-repeater-card: history fetch failed", err);
    } finally {
      this._historyInProgress = false;
      this._renderCharts();
    }
  }

  // ── Render ────────────────────────────────────────────────────────
  _render() {
    const root = this.shadowRoot;
    const t = this._activeTab;
    root.innerHTML = `<style>${NATIVE_STYLE}${CONSOLE_STYLE}${STYLE}</style>
      <ha-card class="card">
        <div class="header" id="hdr"></div>
        ${tabs(
          [
            { id: "info", label: "Information" },
            { id: "settings", label: "Settings" },
            { id: "console", label: "Console" },
          ],
          t,
        )}
        <div class="tab-panel${t === "info" ? " active" : ""}" id="panel-info">
          <div class="stats" id="stats"></div>
          <div id="firmware"></div>
          <div id="neighbors"></div>
          <div class="charts" id="charts"></div>
        </div>
        <div class="tab-panel${t === "settings" ? " active" : ""}" id="panel-settings">
          <div id="settings"></div>
        </div>
        <div class="tab-panel${t === "console" ? " active" : ""}" id="panel-console">
          <div id="console"></div>
        </div>
      </ha-card>`;

    onTab(root, (tab) => {
      if (tab === this._activeTab) return;
      this._activeTab = tab;
      root.querySelectorAll(".tab-panel").forEach((p) =>
        p.classList.toggle("active", p.id === `panel-${this._activeTab}`),
      );
      if (this._activeTab === "console")
        setTimeout(() => root.querySelector(".console-input")?.focus(), 50);
    });

    this._renderHeader();
    this._renderStats();
    this._renderFirmware();
    this._renderNeighborMap();
    this._renderSettings();
    this._renderConsole();
    this._renderCharts();
    this._watchConsoleSize();
  }

  // Lets the console reach down to the bottom of the window. Fires when its
  // tab is opened, too.
  _watchConsoleSize() {
    this._sizeObserver?.disconnect();
    this._sizeObserver = new ResizeObserver(() => this._fitConsole());
    const panel = this.shadowRoot.getElementById("panel-console");
    if (panel) this._sizeObserver.observe(panel);
    // The containers change when something around the card loads late.
    for (let n = this; n; n = n.assignedSlot || n.parentNode || n.host)
      if (n instanceof Element) this._sizeObserver.observe(n);
    window.removeEventListener("resize", this._onResize);
    window.addEventListener("resize", this._onResize);
  }

  _fitConsole() {
    const pane = this.shadowRoot.querySelector(".console-pane");
    if (!pane?.offsetHeight) return;
    // Position with everything scrolled to the top.
    let top = pane.getBoundingClientRect().top;
    const scrollers = [document.scrollingElement];
    for (let n = this; n; n = n.assignedSlot || n.parentNode || n.host) {
      top += n.scrollTop || 0;
      if (n instanceof Element && getComputedStyle(n).overflowY !== "visible")
        scrollers.push(n);
    }
    const room = Math.floor(window.innerHeight - top);
    const set = (h) => this.style.setProperty("--console-height", `${h}px`);
    set(room);
    // The dashboard leaves space below its cards. Make room for that, so the
    // page doesn't scroll and hide the card's top behind the HA header. More
    // than that is other cards, which stay below.
    const extra = Math.max(
      ...scrollers.map((n) => n.scrollHeight - n.clientHeight),
    );
    set(room - (extra > 0 && extra <= 200 ? extra : 16));
  }

  _renderHeader() {
    const el = this.shadowRoot.getElementById("hdr");
    if (!el) return;
    if (!this._repeaters.length) {
      el.outerHTML = `<div class="placeholder">No MeshCore repeaters found.<br>
        Configure at least one repeater in the integration's
        <code>Configure → Tracked repeaters</code> dialog.</div>`;
      // Hide stats/charts containers
      const stats = this.shadowRoot.getElementById("stats");
      if (stats) stats.remove();
      const charts = this.shadowRoot.getElementById("charts");
      if (charts) charts.remove();
      return;
    }
    const r = this._selected();
    if (!r) return;
    const initial = (r.name[0] || "?").toUpperCase();
    const onlineDot = `<div class="dot ${r.online ? "online" : ""}"></div>`;
    const title = this._config.title || r.name;
    const selector =
      this._repeaters.length > 1
        ? field('id="rep-select"', {
            type: "select",
            label: "Repeater",
            options: this._repeaters.map((rr) => [
              rr.pubkey10,
              `${rr.name} (${rr.pubkey10.slice(0, 6)})`,
            ]),
            value: r.pubkey10,
          })
        : "";
    const html = `
      <div class="icon">${esc(initial)}${onlineDot}</div>
      <div class="meta">
        <div class="name">${esc(title)}</div>
        <div class="sub">${r.pubkey10} · ${r.online ? "online" : "offline"}</div>
      </div>
      ${selector}`;
    // Runs on every state update; a rebuild would close an open dropdown.
    if (el._html === html) return;
    el._html = html;
    el.innerHTML = html;
    hydrate(el, this._hass);

    const sel = el.querySelector("#rep-select");
    if (sel)
      sel.addEventListener("change", () => {
        this._selectedPubkey = sel.value;
        this._historyLoadedFor = null;
        this._renderHeader();
        this._renderStats();
        this._renderFirmware();
        this._renderNeighborMap();
        this._renderSettings();
        this._renderConsole();
        this._renderCharts();
        this._loadHistory(false);
      });
  }

  _renderStats() {
    const el = this.shadowRoot.getElementById("stats");
    if (!el) return;
    const r = this._selected();
    if (!r) {
      el.innerHTML = "";
      return;
    }

    const html = this._config.stats
      .map((key) => {
        const eid = r.sensorEntries[key];
        const meta = STAT_META[key] || { label: key, unit: "" };
        if (!eid) {
          return `
          <div class="stat unavail">
            <div class="label">${meta.icon ? `<span>${meta.icon}</span>` : ""}${esc(meta.label)}</div>
            <div class="value">—</div>
          </div>`;
        }
        const st = this._hass?.states?.[eid];
        const fmt = pickFmt(
          key,
          st?.state,
          st?.attributes?.unit_of_measurement,
        );
        return `
        <div class="stat ${fmt.cls}" title="${esc(eid)}">
          <div class="label">${meta.icon ? `<span>${meta.icon}</span>` : ""}${esc(meta.label)}</div>
          <div class="value">${esc(fmt.value)}${fmt.unit ? `<span class="unit">${esc(fmt.unit)}</span>` : ""}</div>
        </div>`;
      })
      .join("");
    el.innerHTML = html;
  }

  // Firmware version from the integration's update entity (meshcore-ha 3.0.5+).
  _renderFirmware() {
    const el = this.shadowRoot.getElementById("firmware");
    if (!el) return;
    const pk = this._selected()?.pubkey10;
    const states = this._hass?.states || {};
    const upd = pk && states[`update.meshcore_${pk}_firmware`];
    if (!upd) {
      el.innerHTML = "";
      return;
    }
    const a = upd.attributes || {};
    const installed = a.installed_version || "unknown";
    const available = upd.state === "on" && a.latest_version;
    const url = /^https?:\/\//i.test(a.release_url || "") ? a.release_url : "";
    const btnId = `button.meshcore_${pk}_refresh_firmware`;
    const busy = this._firmwareBusy === pk;
    const latest = !available
      ? ""
      : url
        ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(a.latest_version)} available</a>`
        : `<span class="fw-new">${esc(a.latest_version)} available</span>`;
    const html = `<div class="fw-row">
        <span class="fw-label">Firmware</span>
        <span>${esc(installed)}</span>
        ${latest}
        ${states[btnId] ? `${button(busy ? "Checking…" : "Refresh", 'id="fw-refresh" title="Ask the repeater for its firmware version"', { kind: "plain", disabled: busy })}` : ""}
      </div>`;
    // State updates are frequent; leave the DOM alone when nothing changed.
    if (el._html === html && el.firstChild) return;
    el._html = html;
    el.innerHTML = html;
    el.querySelector("#fw-refresh")?.addEventListener("click", () =>
      this._refreshFirmware(pk, btnId),
    );
  }

  async _refreshFirmware(pk, btnId) {
    if (this._firmwareBusy) return;
    this._firmwareBusy = pk;
    this._renderFirmware();
    try {
      await this._hass.callService("button", "press", { entity_id: btnId });
      this._showToast("Firmware version updated");
    } catch (err) {
      this._showToast(`Firmware check failed: ${err?.message || err}`);
    } finally {
      this._firmwareBusy = null;
      this._renderFirmware();
    }
  }

  _getNeighbors() {
    if (!this._hass?.states || !this._selectedPubkey) return [];
    const repPrefix = this._selectedPubkey.toLowerCase(); // 10 chars
    const neighbors = [];
    for (const [id, st] of Object.entries(this._hass.states)) {
      // `_neighbor_<pubkey6>` only: skips `_neighbor_count` and `…_seen`.
      if (!id.startsWith(`sensor.meshcore_${repPrefix}_neighbor_`)) continue;
      if (!/_neighbor_[a-f0-9]{6}$/i.test(id)) continue;
      const snr = parseFloat(st.state);
      if (isNaN(snr)) continue;
      const neighborPk = st.attributes?.pubkey_prefix || "";
      const seenSt = this._hass.states[`${id}_seen`];
      const seen48h = seenSt ? parseInt(seenSt.state, 10) : null;
      // Look up neighbor GPS from their contact binary_sensor.
      let lat = null,
        lon = null;
      if (neighborPk) {
        const prefix6 = neighborPk.slice(0, 6).toLowerCase();
        for (const [cid, cst] of Object.entries(this._hass.states)) {
          if (!cid.endsWith("_contact")) continue;
          const pk = (cst.attributes?.public_key || "").toLowerCase();
          if (pk.startsWith(prefix6)) {
            lat = cst.attributes?.latitude || cst.attributes?.adv_lat || null;
            lon = cst.attributes?.longitude || cst.attributes?.adv_lon || null;
            if (lat && lon) break;
          }
        }
      }
      neighbors.push({
        pubkey: neighborPk,
        name: st.attributes?.resolved_name || neighborPk.slice(0, 6) || "?",
        snr,
        lastSeen: st.attributes?.last_updated || "",
        seen48h: isNaN(seen48h) ? null : seen48h,
        lat: lat && lat !== 0 ? lat : null,
        lon: lon && lon !== 0 ? lon : null,
      });
    }
    return neighbors;
  }

  _snrColor(snr) {
    if (snr >= 0) return "#4ade80";
    if (snr >= -5) return "#a3e635";
    if (snr >= -12) return "#facc15";
    if (snr >= -20) return "#fb923c";
    return "#f87171";
  }

  // Resolve the binary_sensor.*_contact entity ID for a given pubkey 6-char prefix.
  _contactEntityFor(prefix6) {
    for (const [id, st] of Object.entries(this._hass.states)) {
      if (!id.endsWith("_contact")) continue;
      const pk = (st.attributes?.public_key || "").toLowerCase();
      if (pk.startsWith(prefix6)) return id;
    }
    return null;
  }

  async _renderNeighborMap() {
    const el = this.shadowRoot.getElementById("neighbors");
    if (!el) return;
    if (!this._selectedPubkey || !this._hass?.states) {
      el.innerHTML = "";
      return;
    }

    const neighbors = this._getNeighbors();
    if (!neighbors.length) {
      el.innerHTML = `<div class="nbr-wrap"><div class="nbr-empty">No neighbor data.<br>Enable repeater neighbor tracking in integration settings.</div></div>`;
      return;
    }

    // Find repeater's own contact entity and GPS.
    const rep6 = this._selectedPubkey.slice(0, 6).toLowerCase();
    const selfEntityId = this._contactEntityFor(rep6);
    const selfSt = selfEntityId ? this._hass.states[selfEntityId] : null;
    const selfLat =
      selfSt?.attributes?.latitude || selfSt?.attributes?.adv_lat || null;
    const selfLon =
      selfSt?.attributes?.longitude || selfSt?.attributes?.adv_lon || null;

    // Build entity list and paths for ha-map.
    const entities = [];
    const paths = [];
    const labels = [];
    if (selfEntityId)
      entities.push({ entity_id: selfEntityId, color: "#38bdf8" });

    for (const n of neighbors) {
      const color = this._snrColor(n.snr);
      const nEntityId = n.pubkey
        ? this._contactEntityFor(n.pubkey.slice(0, 6).toLowerCase())
        : null;
      if (nEntityId) entities.push({ entity_id: nEntityId, color });
      if (selfLat && selfLon && n.lat && n.lon) {
        paths.push({
          points: [
            { point: [Number(selfLat), Number(selfLon)], timestamp: new Date() },
            { point: [Number(n.lat), Number(n.lon)], timestamp: new Date() },
          ],
          color,
          radius: 2,
          line: true,
        });
        labels.push({
          id: `snr-${n.pubkey || n.name}`,
          location: [
            (Number(selfLat) + Number(n.lat)) / 2,
            (Number(selfLon) + Number(n.lon)) / 2,
          ],
          text: `${Number(n.snr.toFixed(1))} dB`,
          title: `${n.name}: ${n.snr} dB`,
          color,
        });
      }
    }

    const withGps = neighbors.filter((n) => n.lat && n.lon).length;
    const title = `Neighbors (${neighbors.length}${withGps < neighbors.length ? `, ${withGps} on map` : ""})`;
    const newKey = `${this._selectedPubkey}|${neighbors.map((n) => `${n.pubkey}:${n.snr}`).join(",")}`;

    // If ha-map already exists and data key is unchanged, just refresh hass.
    const existing = el.querySelector("ha-map");
    if (existing && el.dataset.mapKey === newKey) {
      existing.hass = this._hass;
      return;
    }
    el.dataset.mapKey = newKey;

    // ha-map is lazy-loaded by HA. Trigger loading via loadCardHelpers → map card,
    // which pulls in the same module that registers ha-map as a side-effect.
    if (!customElements.get("ha-map")) {
      try {
        if (typeof window.loadCardHelpers === "function") {
          const helpers = await window.loadCardHelpers();
          // createCardElement("map") triggers the dynamic import of hui-map-card,
          // which statically imports ha-map and registers the custom element.
          await helpers.createCardElement({ type: "map", entities: [] });
        }
        await Promise.race([
          customElements.whenDefined("ha-map"),
          new Promise((_, rej) => setTimeout(() => rej(), 10000)),
        ]);
      } catch {
        el.innerHTML = `<div class="nbr-wrap"><div class="nbr-empty">Could not load ha-map.</div></div>`;
        return;
      }
    }

    // Build the DOM: title bar + ha-map inside a fixed-height container.
    const wrap = document.createElement("div");
    wrap.className = "nbr-wrap";
    wrap.innerHTML = `<div class="nbr-title">${esc(title)}</div>`;

    const container = document.createElement("div");
    container.className = "nbr-map-container";
    wrap.appendChild(container);

    const haMap = document.createElement("ha-map");
    haMap.hass = this._hass;
    haMap.entities = entities;
    haMap.paths = paths;
    if (selfLat && selfLon) {
      haMap.centerLatLng = [selfLat, selfLon];
      haMap.zoom = 9;
    }
    container.appendChild(haMap);

    el.innerHTML = "";
    el.appendChild(wrap);
    this._labelMap(haMap, labels);
  }

  // Puts a label on the map for each { id, location, text, title, color }.
  async _labelMap(haMap, labels) {
    const size = [58, 20];
    // Styled inline: it ends up in the shadow root of <ha-map>.
    const element = ({ text, color }) => {
      const div = document.createElement("div");
      div.textContent = text;
      div.style.cssText = `
        box-sizing: border-box; width: ${size[0]}px; height: ${size[1]}px;
        display: flex; align-items: center; justify-content: center;
        border: 1.5px solid ${color}; border-radius: 10px;
        background: var(--card-background-color);
        color: var(--primary-text-color);
        font: 500 11px var(--ha-font-family-body, sans-serif);
        white-space: nowrap; cursor: default;`;
      return div;
    };
    // HA's current map takes elements itself…
    if ("editableLocations" in haMap) {
      haMap.editableLocations = labels.map((l) => ({
        id: l.id,
        location: l.location,
        title: l.title,
        element: element(l),
        elementSize: size,
        fit: false,
      }));
      return;
    }
    // …older ones take Leaflet layers, once Leaflet is loaded.
    for (let i = 0; i < 50 && !haMap.Leaflet; i++)
      await new Promise((res) => setTimeout(res, 200));
    const L = haMap.Leaflet;
    if (!L || !("layers" in haMap)) return;
    haMap.layers = labels.map((l) =>
      L.marker(l.location, {
        icon: L.divIcon({ html: element(l), iconSize: size, className: "" }),
        title: l.title,
        keyboard: false,
        zIndexOffset: 1000,
      }),
    );
  }

  _renderCharts() {
    const el = this.shadowRoot.getElementById("charts");
    if (!el) return;
    const r = this._selected();
    if (!r) {
      el.innerHTML = "";
      return;
    }

    const cards = this._config.charts
      .map((key, idx) => {
        const eid = r.sensorEntries[key];
        const meta = STAT_META[key] || { label: key, unit: "" };
        const st = eid ? this._hass?.states?.[eid] : null;
        const fmt = pickFmt(
          key,
          st?.state,
          st?.attributes?.unit_of_measurement,
        );
        const points = (eid && this._history[eid]) || [];
        const svg = points.length >= 2 ? this._sparkline(points, key) : "";
        const empty = points.length < 2;
        return `
        <div class="chart ${empty ? "empty" : ""}" data-chart-idx="${idx}">
          ${
            empty
              ? `<div>No history yet for ${esc(meta.label.toLowerCase())}.</div>`
              : `
            <div class="head">
              <span class="label">${meta.icon ? `${meta.icon} ` : ""}${esc(meta.label)}</span>
              <span class="last" data-live>${esc(fmt.value)}${fmt.unit ? ` <small style="color:var(--text3)">${esc(fmt.unit)}</small>` : ""}</span>
            </div>
            ${svg}
            <div class="chart-tip"></div>
            <div class="axis">
              <span>−${this._config.hours}h</span>
              <span>now</span>
            </div>`
          }
        </div>`;
      })
      .join("");
    el.innerHTML = cards;
    this._wireChartHover(el, r);
  }

  _wireChartHover(el, r) {
    el.querySelectorAll(".chart:not(.empty)").forEach((chartEl) => {
      const idx = parseInt(chartEl.dataset.chartIdx, 10);
      const key = this._config.charts[idx];
      if (!key) return;
      const eid = r.sensorEntries[key];
      const allPts = (eid && this._history[eid]) || [];
      const meta = STAT_META[key] || { label: key, unit: "" };
      const now = Date.now();
      const xMin = now - this._config.hours * 3600 * 1000;
      const pts = allPts.filter((p) => p.ts >= xMin);
      if (pts.length < 2) return;

      const svgEl = chartEl.querySelector("svg");
      const tip = chartEl.querySelector(".chart-tip");
      const liveEl = chartEl.querySelector("[data-live]");
      const cursorLine = svgEl?.querySelector(".hc");
      const dot = svgEl?.querySelector(".hd");
      if (!svgEl || !tip || !cursorLine || !dot) return;

      const W = 240,
        H = 60,
        PAD = 4;
      const xMax = now;
      const ys = pts.map((p) => p.v);
      let yMin = Math.min(...ys),
        yMax = Math.max(...ys);
      if (yMin === yMax) {
        yMin -= 1;
        yMax += 1;
      }
      if (key === "battery_percentage") {
        yMin = Math.min(0, yMin);
        yMax = Math.max(100, yMax);
      }
      const yScale = (v) =>
        H - PAD - ((v - yMin) / (yMax - yMin)) * (H - 2 * PAD);

      // Store the live label text so we can restore it on mouseleave.
      const liveText = liveEl ? liveEl.innerHTML : "";

      svgEl.addEventListener("mousemove", (e) => {
        const rect = svgEl.getBoundingClientRect();
        const xFrac = Math.max(
          0,
          Math.min(1, (e.clientX - rect.left) / rect.width),
        );
        const ts = xMin + xFrac * (xMax - xMin);

        // Nearest point by timestamp.
        let nearest = pts[0];
        let best = Math.abs(pts[0].ts - ts);
        for (const p of pts) {
          const d = Math.abs(p.ts - ts);
          if (d < best) {
            best = d;
            nearest = p;
          }
        }

        // Update SVG cursor + dot.
        const svgX = (PAD + xFrac * (W - 2 * PAD)).toFixed(1);
        const svgY = yScale(nearest.v).toFixed(1);
        cursorLine.setAttribute("x1", svgX);
        cursorLine.setAttribute("x2", svgX);
        dot.setAttribute("cx", svgX);
        dot.setAttribute("cy", svgY);
        cursorLine.style.display = "";
        dot.style.display = "";

        // Tooltip content.
        const fmt = pickFmt(
          key,
          nearest.v,
          this._hass?.states?.[eid]?.attributes?.unit_of_measurement,
        );
        const d = new Date(nearest.ts);
        const timeStr = d.toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit",
        });
        const dateStr = d.toLocaleDateString([], {
          month: "short",
          day: "numeric",
        });
        tip.innerHTML = `${esc(fmt.value)}${fmt.unit ? `<span style="color:var(--text3);margin-left:2px;font-size:10px">${esc(fmt.unit)}</span>` : ""}<span class="tip-time">${esc(dateStr)} ${esc(timeStr)}</span>`;
        tip.style.display = "block";

        // Position tooltip: keep it inside the chart horizontally.
        const chartRect = chartEl.getBoundingClientRect();
        const svgTop = rect.top - chartRect.top;
        const rawLeft = e.clientX - chartRect.left;
        const tipW = tip.offsetWidth || 140;
        tip.style.top = `${Math.max(0, svgTop - 28)}px`;
        tip.style.left = `${Math.max(0, Math.min(rawLeft - tipW / 2, chartRect.width - tipW))}px`;

        // Show hovered value in the header instead of live value.
        if (liveEl) liveEl.innerHTML = tip.innerHTML;
      });

      svgEl.addEventListener("mouseleave", () => {
        cursorLine.style.display = "none";
        dot.style.display = "none";
        tip.style.display = "none";
        if (liveEl) liveEl.innerHTML = liveText;
      });
    });
  }

  // Build a sparkline polyline + smooth fill underneath for a series of
  // {ts, v} points spanning the configured `hours` window.
  _sparkline(points, key) {
    const W = 240,
      H = 60,
      PAD = 4;
    const now = Date.now();
    const start = now - this._config.hours * 3600 * 1000;
    // Clamp to the visible window.
    const pts = points.filter((p) => p.ts >= start);
    if (pts.length < 2) return "";

    const ys = pts.map((p) => p.v);
    const xMin = start,
      xMax = now;
    let yMin = Math.min(...ys),
      yMax = Math.max(...ys);
    // For series with no variance, pad ±1 so the line doesn't collapse.
    if (yMin === yMax) {
      yMin -= 1;
      yMax += 1;
    }
    // For percentages, lock to 0..100 for clearer interpretation.
    if (key === "battery_percentage") {
      yMin = Math.min(0, yMin);
      yMax = Math.max(100, yMax);
    }

    const xScale = (t) =>
      PAD + ((t - xMin) / (xMax - xMin || 1)) * (W - 2 * PAD);
    const yScale = (v) =>
      H - PAD - ((v - yMin) / (yMax - yMin || 1)) * (H - 2 * PAD);

    const linePath = pts
      .map(
        (p, i) =>
          `${i === 0 ? "M" : "L"}${xScale(p.ts).toFixed(1)},${yScale(p.v).toFixed(1)}`,
      )
      .join(" ");
    const areaPath = `${linePath} L${xScale(pts[pts.length - 1].ts).toFixed(1)},${H - PAD} L${xScale(pts[0].ts).toFixed(1)},${H - PAD} Z`;

    const colour = "var(--accent)";
    return `
      <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
        <defs>
          <linearGradient id="g" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="${colour}" stop-opacity="0.35"/>
            <stop offset="100%" stop-color="${colour}" stop-opacity="0"/>
          </linearGradient>
        </defs>
        <path d="${areaPath}" fill="url(#g)" stroke="none"/>
        <path d="${linePath}" fill="none" stroke="${colour}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
        <line class="hc" x1="0" y1="${PAD}" x2="0" y2="${H - PAD}" stroke="var(--text3,#64748b)" stroke-width="1" stroke-dasharray="3 2" style="display:none" pointer-events="none"/>
        <circle class="hd" cx="0" cy="0" r="3" fill="${colour}" stroke="var(--bg,#161a1d)" stroke-width="1.5" style="display:none" pointer-events="none"/>
      </svg>`;
  }

  // ── Repeater Settings ─────────────────────────────────────────────

  _renderSettings() {
    const el = this.shadowRoot.getElementById("settings");
    if (!el) return;

    const QUICK = [
      { label: "ver", cmd: "ver", tip: "Show the repeater's firmware version" },
      { label: "clock", cmd: "clock", tip: "Show the repeater's current date and time" },
      { label: "clock sync", cmd: "clock sync", tip: "Set the repeater's clock to the time on this computer or phone. It can only move forwards." },
      { label: "advert", cmd: "advert", tip: "Announce the repeater to the whole mesh" },
      { label: "advert 0-hop", cmd: "advert.zerohop", tip: "Announce the repeater only to nodes in direct range" },
      { label: "find neighbors", cmd: "discover.neighbors", tip: "Ask nearby repeaters to respond, to update the neighbor list" },
      { label: "clear stats", cmd: "clear stats", tip: "Reset the repeater's statistics counters" },
      { label: "clkreboot", cmd: "clkreboot", tip: "Reset the clock to its firmware default (May 2024) and reboot. Use it when the clock is ahead, then run clock sync.", kind: "warning" },
      { label: "reboot", cmd: "reboot", tip: "Restart the repeater. It is offline for a moment.", kind: "danger" },
    ];

    // Each setting: { key, label, cmd (set), get, type, placeholder, attrs[] }
    // Radio group is special: apply all four via "set radio {freq},{bw},{sf},{cr}"
    const SECTIONS = [
      {
        title: "Radio",
        applyAll: {
          label: "Apply Radio (requires reboot)",
          cmd: "set radio",
          keys: ["freq", "bw", "sf", "cr"],
        },
        settings: [
          {
            key: "freq",
            label: "Frequency (MHz)",
            get: "get radio",
            type: "number",
            placeholder: "869.525",
            attrs: ["freq", "frequency", "lora_freq"],
          },
          {
            key: "bw",
            label: "Bandwidth (kHz)",
            get: "get radio",
            type: "number",
            placeholder: "62.5",
            attrs: ["bw", "bandwidth", "lora_bw"],
          },
          {
            key: "sf",
            label: "Spread Factor",
            get: "get radio",
            type: "number",
            placeholder: "10",
            attrs: ["sf", "spread_factor", "lora_sf"],
          },
          {
            key: "cr",
            label: "Coding Rate",
            get: "get radio",
            type: "number",
            placeholder: "5",
            attrs: ["cr", "coding_rate", "lora_cr"],
          },
          {
            key: "tx",
            label: "TX Power (dBm)",
            cmd: "set tx",
            get: "get tx",
            type: "number",
            placeholder: "20",
            attrs: ["tx_power", "txpower", "tx_pwr", "tx"],
          },
          {
            key: "dutycycle",
            label: "Duty Cycle (%)",
            cmd: "set dutycycle",
            get: "get dutycycle",
            type: "number",
            placeholder: "1-100, fw 1.15+",
            attrs: [],
          },
          {
            key: "radio.rxgain",
            label: "RX Boost Gain",
            cmd: "set radio.rxgain",
            get: "get radio.rxgain",
            type: "number",
            placeholder: "",
            options: ON_OFF,
            attrs: [],
          },
          {
            key: "radio.fem.rxgain",
            label: "Amplifier RX Gain",
            cmd: "set radio.fem.rxgain",
            get: "get radio.fem.rxgain",
            type: "number",
            placeholder: "",
            options: ON_OFF,
            attrs: [],
          },
          {
            key: "cad",
            label: "Listen First (CAD)",
            cmd: "set cad",
            get: "get cad",
            type: "number",
            placeholder: "",
            options: ON_OFF,
            attrs: [],
          },
        ],
      },
      {
        title: "Identity",
        settings: [
          {
            key: "name",
            label: "Name",
            cmd: "set name",
            get: "get name",
            type: "text",
            placeholder: "repeater name",
            attrs: ["adv_name", "name"],
          },
          {
            key: "lat",
            label: "Latitude",
            cmd: "set lat",
            get: "get lat",
            type: "text",
            placeholder: "0.000000",
            attrs: ["lat", "latitude", "adv_lat"],
          },
          {
            key: "lon",
            label: "Longitude",
            cmd: "set lon",
            get: "get lon",
            type: "text",
            placeholder: "0.000000",
            attrs: ["lon", "longitude", "adv_lon"],
          },
          {
            key: "owner.info",
            label: "Owner Info",
            cmd: "set owner.info",
            get: "get owner.info",
            type: "text",
            placeholder: "owner info text",
            attrs: ["owner_info"],
          },
        ],
      },
      {
        title: "Repeater Behavior",
        settings: [
          {
            key: "flood.max",
            label: "Flood Max Hops",
            cmd: "set flood.max",
            get: "get flood.max",
            type: "number",
            placeholder: "0-64",
            attrs: ["flood_max"],
          },
          {
            key: "flood.max.unscoped",
            label: "Flood Max, No Region",
            cmd: "set flood.max.unscoped",
            get: "get flood.max.unscoped",
            type: "number",
            placeholder: "0-64",
            attrs: [],
          },
          {
            key: "flood.max.advert",
            label: "Flood Max, Adverts",
            cmd: "set flood.max.advert",
            get: "get flood.max.advert",
            type: "number",
            placeholder: "0-64",
            attrs: [],
          },
          {
            key: "path.hash.mode",
            label: "Path Hash Mode",
            cmd: "set path.hash.mode",
            get: "get path.hash.mode",
            type: "number",
            placeholder: "",
            options: ["0", "1", "2"],
            attrs: [],
          },
          {
            key: "loop.detect",
            label: "Loop Detection",
            cmd: "set loop.detect",
            get: "get loop.detect",
            type: "number",
            placeholder: "",
            options: ["off", "minimal", "moderate", "strict"],
            attrs: [],
          },
          {
            key: "af",
            label: "Air-time Factor (old)",
            cmd: "set af",
            get: "get af",
            type: "number",
            placeholder: "1",
            attrs: ["af", "air_time_factor"],
          },
          {
            key: "advert.interval",
            label: "Advert Interval (min)",
            cmd: "set advert.interval",
            get: "get advert.interval",
            type: "number",
            placeholder: "60-240, 0 = off",
            attrs: ["advert_interval"],
          },
          {
            key: "flood.advert.interval",
            label: "Flood Advert (hours)",
            cmd: "set flood.advert.interval",
            get: "get flood.advert.interval",
            type: "number",
            placeholder: "3-168, 0 = off",
            attrs: ["flood_advert_interval"],
          },
          {
            key: "repeat",
            label: "Repeat Packets",
            cmd: "set repeat",
            get: "get repeat",
            type: "text",
            placeholder: "",
            options: ON_OFF,
            attrs: ["repeat"],
          },
          {
            key: "int.thresh",
            label: "Interf. Threshold (dB)",
            cmd: "set int.thresh",
            get: "get int.thresh",
            type: "number",
            placeholder: "14",
            attrs: ["int_thresh"],
          },
          {
            key: "agc.reset.interval",
            label: "AGC Reset (seconds)",
            cmd: "set agc.reset.interval",
            get: "get agc.reset.interval",
            type: "number",
            placeholder: "0-1020, 0 = off",
            attrs: ["agc_reset_interval"],
          },
          {
            key: "multi.acks",
            label: "Multi ACKs",
            cmd: "set multi.acks",
            get: "get multi.acks",
            type: "number",
            placeholder: "",
            options: ["0", "1"],
            attrs: ["multi_acks"],
          },
          {
            key: "txdelay",
            label: "TX Delay Factor",
            cmd: "set txdelay",
            get: "get txdelay",
            type: "number",
            placeholder: "0-2",
            attrs: ["txdelay"],
          },
          {
            key: "rxdelay",
            label: "RX Delay Base",
            cmd: "set rxdelay",
            get: "get rxdelay",
            type: "number",
            placeholder: "0-20",
            attrs: ["rxdelay"],
          },
          {
            key: "direct.txdelay",
            label: "Direct TX Delay",
            cmd: "set direct.txdelay",
            get: "get direct.txdelay",
            type: "number",
            placeholder: "0-2",
            attrs: ["direct_txdelay"],
          },
        ],
      },
      {
        title: "Security",
        settings: [
          {
            key: "guest.password",
            label: "Guest Password",
            cmd: "set guest.password",
            type: "password",
            placeholder: "(set new)",
            attrs: [],
          },
          {
            key: "ro.password",
            label: "Read-only Password",
            cmd: "set ro.password",
            type: "password",
            placeholder: "(set new)",
            attrs: [],
          },
          {
            key: "allow.read.only",
            label: "Allow Read-only",
            cmd: "set allow.read.only",
            get: "get allow.read.only",
            type: "text",
            placeholder: "",
            options: ON_OFF,
            attrs: [],
          },
        ],
      },
    ];

    const r = this._selected();
    const sensorAttrs = r?.online_entity
      ? this._hass?.states?.[r.online_entity]?.attributes || {}
      : {};

    // Flatten settings for index lookup.
    const allSettings = SECTIONS.flatMap((s) => s.settings);

    // Build get-command → [keys] map so clicking "get radio" populates all 4 radio fields.
    const getMap = {};
    for (const s of allSettings) {
      if (!s.get) continue;
      (getMap[s.get] = getMap[s.get] || []).push(s.key);
    }

    const quickHtml = QUICK.map(
      (q) =>
        button(q.label, `data-cmd="${esc(q.cmd)}" title="${esc(q.tip)}"`, { kind: q.kind }),
    ).join("");

    const sectionsHtml = SECTIONS.map((sec) => {
      const rowsHtml = sec.settings
        .map((s) => {
          const idx = allSettings.indexOf(s);
          const current = (s.attrs || []).reduce(
            (v, a) => (v !== "" ? v : (sensorAttrs[a] ?? "")),
            "",
          );
          const getKeys = s.get ? (getMap[s.get] || [s.key]).join(",") : "";
          const getBtn = s.get
            ? button("Get", `data-getcmd="${esc(s.get)}" data-getkeys="${esc(getKeys)}" title="Read current value from device"`, { kind: "plain" })
            : "";
          const applyBtn = s.cmd
            ? button("Apply", `data-apply-idx="${idx}"`)
            : "";
          // No value is preselected: Apply must not send one nobody has read.
          const input = field(
            `data-setting-key="${esc(s.key)}"${s.options ? "" : ` data-setting-idx="${idx}"`}`,
            {
              type: s.options ? "select" : s.type,
              label: s.label,
              options: s.options,
              placeholder: s.placeholder,
              value: s.options ? String(current) : current,
            },
          );
          return `<div class="rpt-row">
          ${input}
          ${getBtn}
          ${applyBtn}
        </div>`;
        })
        .join("");

      const applyAllBtn = sec.applyAll
        ? `<div class="rpt-row">
          ${button(sec.applyAll.label, `data-apply-all="${esc(sec.applyAll.cmd)}" data-keys="${esc(sec.applyAll.keys.join(","))}"`)}
        </div>`
        : "";

      return `<div class="rpt-section-head">${esc(sec.title)}</div>${rowsHtml}${applyAllBtn}`;
    }).join("");

    el.innerHTML = `
      <div class="rpt-actions">${quickHtml}</div>
      <div class="rpt-form">${sectionsHtml}</div>`;
    hydrate(el, this._hass);
    const valueOf = (key) =>
      String(
        el.querySelector(`[data-setting-key="${key}"]`)?.value ?? "",
      ).trim();

    el.querySelectorAll(".rpt-actions [data-cmd]").forEach((btn) =>
      btn.addEventListener("click", () =>
        this._execConsoleCmd(btn.dataset.cmd, null, true),
      ),
    );
    el.querySelectorAll("[data-getcmd]").forEach((btn) =>
      btn.addEventListener("click", () => {
        const keys = btn.dataset.getkeys ? btn.dataset.getkeys.split(",") : [];
        this._execConsoleCmd(btn.dataset.getcmd, keys.length ? keys : null);
      }),
    );
    el.querySelectorAll("[data-apply-idx]").forEach((btn) => {
      const s = allSettings[parseInt(btn.dataset.applyIdx, 10)];
      btn.addEventListener("click", () => {
        const val = valueOf(s.key);
        if (val) this._execConsoleCmd(`${s.cmd} ${val}`);
      });
    });
    el.querySelectorAll("[data-apply-all]").forEach((btn) => {
      const cmd = btn.dataset.applyAll;
      const keys = btn.dataset.keys.split(",");
      btn.addEventListener("click", () => {
        const vals = keys.map(valueOf);
        if (vals.every((v) => v))
          this._execConsoleCmd(`${cmd} ${vals.join(",")}`);
      });
    });
    el.querySelectorAll("[data-setting-idx]").forEach((input) => {
      input.addEventListener("keydown", (e) => {
        if (e.key !== "Enter") return;
        const s = allSettings[parseInt(input.dataset.settingIdx, 10)];
        const val = valueOf(s.key);
        if (s?.cmd && val) this._execConsoleCmd(`${s.cmd} ${val}`);
      });
    });
  }

  // ── CLI Console ───────────────────────────────────────────────────

  async _resolveEntryId() {
    if (this._config.entry_id) return this._config.entry_id;
    const r = this._selected();
    if (!r) return null;
    const eid = r.online_entity || Object.values(r.sensorEntries)[0];
    if (!eid) return null;
    // The frontend's entity registry has no config entry, but the entity's
    // device does.
    const deviceId = this._hass?.entities?.[eid]?.device_id;
    const fromReg = this._hass?.devices?.[deviceId]?.config_entries?.[0];
    if (fromReg) return fromReg;
    // Fallback: query entity registry via WebSocket.
    try {
      const entry = await this._hass.callWS({
        type: "config/entity_registry/get",
        entity_id: eid,
      });
      return entry?.config_entry_id || null;
    } catch {
      return null;
    }
  }

  // Run one companion command (admin-only since meshcore-ha 3.0). Error-shaped
  // responses such as {error: "rejected"} or {error: "no_response"} throw.
  async _execCommand(entryId, command) {
    if (this._hass?.user?.is_admin === false)
      throw new Error("This action needs a Home Assistant administrator");
    const r = await this._hass.callService(
      "meshcore",
      "execute_command",
      { entry_id: entryId, command },
      undefined,
      false,
      true,
    );
    const resp = r?.response;
    if (resp && typeof resp === "object" && resp.error) {
      const why = resp.code_string || resp.reason || resp.message;
      throw new Error(why ? `${resp.error} (${why})` : String(resp.error));
    }
    return resp;
  }

  async _subscribeConsole() {
    if (this._consoleUnsub || this._subscribing || !this._hass?.connection)
      return;
    this._subscribing = true;
    try {
      this._consoleUnsub = await this._hass.connection.subscribeEvents(
        (event) => this._onConsoleEvent(event),
        "meshcore_message",
      );
      if (!this.isConnected) {
        this._consoleUnsub();
        this._consoleUnsub = null;
      }
    } catch (err) {
      console.warn(
        "meshcore-repeater-card: console event subscription failed",
        err,
      );
    } finally {
      this._subscribing = false;
    }
  }

  _onConsoleEvent(event) {
    const d = event.data;
    if (d?.message_type !== "direct" || d.outgoing) return;
    // 3.0 tags every event with its companion; ignore other companions' replies.
    if (d.entry_id && this._consoleEntryId && d.entry_id !== this._consoleEntryId)
      return;
    const r = this._selected();
    if (!r) return;
    // The name can differ (renamed in HA, or not unique), the key can't.
    const from = String(d.pubkey_prefix || "").toLowerCase();
    if (
      from
        ? !from.startsWith(r.pubkey10)
        : (d.sender_name || "").toLowerCase() !== r.name.toLowerCase()
    )
      return;
    this._loadConsoleLog();
    const msg = d.message || "";
    const text = msg.replace(/^>\s*/, "").trim();
    // Replies don't name their command; they come in the order of sending.
    const waiting = this._awaiting.shift();
    clearTimeout(waiting?.timer);
    const entry = waiting?.entry || { ts: Date.now() };
    if (!waiting) this._consoleLog.push(entry);
    const failed = waiting && /^(err|unknown|\?\?)/i.test(text);
    entry.status = failed ? "err" : "ok";
    // "password" echoes the new one.
    entry[failed ? "error" : "output"] = waiting?.secret
      ? text.replaceAll(waiting.secret, "••••")
      : text;
    this._updateConsole();
    if (waiting?.keys) this._populateSettingInputs(waiting.keys, msg);
    if (waiting?.toast) this._showToast(text);
  }

  _showToast(msg) {
    notify(this, msg);
  }

  _populateSettingInputs(keys, response) {
    const el = this.shadowRoot.getElementById("settings");
    if (!el) return;
    // "Error: unsupported", "Unknown command" or "??: key" is not a value.
    if (/^\s*(err|unknown|\?\?)/i.test(response)) return;
    const trimmed = response.trim().replace(/^>\s*/, "");
    if (keys.length === 1) {
      setField(
        el.querySelector(`[data-setting-key="${keys[0]}"]`),
        trimmed.replace(/^([\d.]+)%$/, "$1"),
      );
    } else {
      // Multi-value response (e.g. "get radio" → "869525000,250,10,5")
      const parts = trimmed.split(",").map((p) => p.trim());
      keys.forEach((key, i) => {
        setField(el.querySelector(`[data-setting-key="${key}"]`), parts[i]);
      });
    }
  }

  // Only a hint: the companion stamps its messages and adverts with this clock.
  async _checkCompanionClock(entryId, entry) {
    try {
      const secs = Number((await this._execCommand(entryId, "get_time"))?.time);
      if (!secs || Math.abs(secs - Date.now() / 1000) < 300) return;
      entry.note = `The companion's own clock is wrong: ${new Date(secs * 1000).toLocaleString()}`;
      this._updateConsole();
    } catch {
      // Not worth failing the command for.
    }
  }

  async _execConsoleCmd(cmd, keys = null, toast = false) {
    cmd = cmd.trim();
    if (!cmd) return;
    this._loadConsoleLog();
    const r = this._selected();
    const secret = SECRET_CMD.exec(cmd);
    const entry = {
      cmd: secret ? `${secret[1]} ••••` : cmd,
      status: "pending",
      ts: Date.now(),
    };
    this._consoleLog.push(entry);
    this._updateConsole();
    const fail = (error) => {
      entry.status = "err";
      entry.error = error;
      this._updateConsole();
    };
    if (!r) return fail("No repeater selected.");
    const entryId = await this._resolveEntryId();
    if (!entryId)
      return fail("entry_id unknown — add entry_id: <id> to card config.");
    // Push to history (skip consecutive duplicate, cap at 50).
    if (!secret && this._consoleHistory[this._consoleHistory.length - 1] !== cmd) {
      this._consoleHistory.push(cmd);
      if (this._consoleHistory.length > 50) this._consoleHistory.shift();
      try { localStorage.setItem("meshcore_rpt_cmd_history", JSON.stringify(this._consoleHistory)); } catch {}
    }
    this._historyIdx = -1;

    this._consoleEntryId = entryId;
    let waiting = null;
    try {
      // A login that gets no reply is not fatal (the session may still be
      // open), so note it and let the command itself decide.
      const password = this._config.login_password ?? "";
      const loginKey = JSON.stringify([entryId, r.pubkey10, password]);
      if (this._loginKey !== loginKey) {
        try {
          await this._execCommand(
            entryId,
            `send_login_sync ${r.pubkey10} ${quoteArg(password)}`,
          );
          this._loginKey = loginKey;
        } catch (err) {
          entry.note = `Login: ${err?.message || String(err)}`;
          this._updateConsole();
        }
      }
      // "clock sync" would set the repeater to the companion's clock, which
      // can be wrong, so send the actual time instead.
      const sync = /^clock sync$/i.test(cmd);
      if (sync) await this._checkCompanionClock(entryId, entry);
      const text = sync ? `time ${Math.floor(Date.now() / 1000)}` : cmd;
      const replies = !NO_REPLY_CMD.test(cmd);
      if (replies) {
        // Only now, so the login's response isn't taken for the reply, yet
        // before the send: the reply can beat the service response.
        waiting = {
          entry,
          keys,
          toast,
          secret: secret && cmd.slice(secret[1].length).trim(),
        };
        waiting.timer = setTimeout(() => {
          // The session may have expired, or the repeater rebooted.
          this._loginKey = null;
          this._stopWaiting(waiting);
          fail("No reply within 30 seconds.");
        }, REPLY_TIMEOUT);
        this._awaiting.push(waiting);
      }
      await this._execCommand(
        entryId,
        `send_cmd ${r.pubkey10} ${quoteArg(text)}`,
      );
      if (!replies) {
        this._loginKey = null;
        entry.status = "ok";
        entry.output = "Sent. The repeater doesn't reply to this command.";
        this._updateConsole();
        if (toast) this._showToast("Sent");
      }
    } catch (err) {
      this._stopWaiting(waiting);
      this._loginKey = null;
      fail(err?.message || String(err));
      if (toast) this._showToast(`✗ ${entry.error}`);
    }
  }

  _stopWaiting(waiting) {
    if (!waiting) return;
    clearTimeout(waiting.timer);
    const i = this._awaiting.indexOf(waiting);
    if (i >= 0) this._awaiting.splice(i, 1);
  }

  // Each repeater has its own log, kept for the browser session.
  _loadConsoleLog() {
    const pk = this._selected()?.pubkey10 || "";
    if (pk === this._consoleFor) return;
    this._consoleFor = pk;
    for (const w of this._awaiting.splice(0)) clearTimeout(w.timer);
    try {
      this._consoleLog =
        JSON.parse(sessionStorage.getItem(`meshcore_rpt_console:${pk}`)) || [];
    } catch {
      this._consoleLog = [];
    }
    for (const e of this._consoleLog)
      if (e.status === "pending") {
        e.status = "err";
        e.error = "Console closed before a reply came.";
      }
  }

  _renderConsole() {
    const el = this.shadowRoot.getElementById("console");
    if (!el) return;
    const admin = this._hass?.user?.is_admin !== false;
    el.innerHTML = `<div class="console-pane">
      ${commandList(`Available Commands${admin ? "" : " (administrators only)"}`, REPEATER_COMMANDS)}
      <div class="console-main">
        <div class="console-head">
          <div class="console-head-info">
            <div class="console-title">Console</div>
            <div class="console-count"></div>
          </div>
          ${iconButton("mdi:delete-sweep", "Clear log", 'data-action="clear-console"')}
        </div>
        <div class="console-log"></div>
        <div class="console-input-wrap">
          <span class="console-prompt-label">&gt;</span>
          <input class="console-input" placeholder="Enter repeater command…" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" data-bwignore />
          ${button("Run", 'class="console-send-btn"', { kind: "primary" })}
        </div>
      </div>
    </div>`;
    this._updateConsole();
    const input = el.querySelector(".console-input");
    const run = () => {
      const cmd = input.value.trim();
      input.value = "";
      this._execConsoleCmd(cmd);
    };
    onCommandPick(el, (text) => {
      input.value = text;
      input.focus();
    });
    el.querySelector('[data-action="clear-console"]').addEventListener(
      "click",
      () => {
        this._consoleLog = [];
        this._updateConsole();
      },
    );
    el.querySelector(".console-send-btn").addEventListener("click", run);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        run();
        return;
      }
      const hist = this._consoleHistory;
      if (e.key === "ArrowUp" && hist.length) {
        e.preventDefault();
        this._historyIdx =
          this._historyIdx < 0
            ? hist.length - 1
            : Math.max(0, this._historyIdx - 1);
        input.value = hist[this._historyIdx];
        input.setSelectionRange(input.value.length, input.value.length);
        return;
      }
      if (e.key === "ArrowDown" && hist.length) {
        e.preventDefault();
        if (this._historyIdx < 0) return;
        this._historyIdx++;
        if (this._historyIdx >= hist.length) {
          this._historyIdx = -1;
          input.value = "";
        } else input.value = hist[this._historyIdx];
        input.setSelectionRange(input.value.length, input.value.length);
      }
    });
  }

  // Shows and saves the log, leaving a half-typed command alone.
  _updateConsole() {
    this._loadConsoleLog();
    const log = this._consoleLog;
    if (log.length > 50) log.splice(0, log.length - 50);
    if (this._consoleFor)
      try {
        sessionStorage.setItem(
          `meshcore_rpt_console:${this._consoleFor}`,
          JSON.stringify(log),
        );
      } catch {}
    const el = this.shadowRoot.querySelector(".console-log");
    if (!el) return;
    this.shadowRoot.querySelector(".console-count").textContent =
      `${log.length} command${log.length === 1 ? "" : "s"}`;
    if (log.length) renderConsoleEntries(el, log);
    else
      el.innerHTML = `<div class="console-empty">No commands yet.<br>Type a repeater command below and press Enter.<br><span style="opacity:0.55">e.g. <code>ver</code> · <code>get radio</code></span></div>`;
    el.scrollTop = el.scrollHeight;
  }

  getCardSize() {
    return 5;
  }
  static getConfigElement() {
    return document.createElement("meshcore-repeater-card-editor");
  }
  static getStubConfig() {
    return {};
  }
}

// Guarded: a leftover dashboard resource from an older install may load this
// file a second time.
if (!customElements.get("meshcore-repeater-card"))
  customElements.define("meshcore-repeater-card", MeshcoreRepeaterCard);

/* ───────────────────────── Visual editor ───────────────────────── */

class MeshcoreRepeaterCardEditor extends NativeCardEditor {
  labels = {
    repeater: "Repeater",
    title: "Title",
    hours: "History window",
    entry_id: "MeshCore device",
    login_password: "Login password",
    stats: "Stat tiles",
    charts: "Charts",
  };
  helpers = {
    repeater: "The first repeater found is used when empty.",
    title: "Defaults to the repeater's name.",
    entry_id: "Only needed if auto-detection fails.",
    login_password: "Admin password of the repeater. Empty if it has none.",
  };

  schema() {
    const metrics = {
      select: {
        multiple: true,
        reorder: true,
        mode: "dropdown",
        options: Object.entries(STAT_META).map(([value, m]) => ({
          value,
          label: `${m.label} (${value})`,
        })),
      },
    };
    const repeaters = discoverRepeaters(this._hass.states)
      .map((r) => ({
        value: r.pubkey10,
        label: `${r.name} (${r.pubkey10.slice(0, 6)})`,
      }))
      .sort((a, b) => a.label.localeCompare(b.label));
    return [
      {
        name: "repeater",
        selector: {
          // Free text stays possible: a prefix or name set in YAML.
          select: { mode: "dropdown", custom_value: true, options: repeaters },
        },
      },
      {
        name: "",
        type: "grid",
        schema: [
          { name: "title", selector: { text: {} } },
          {
            name: "hours",
            selector: {
              number: { min: 1, max: 720, mode: "box", unit_of_measurement: "h" },
            },
          },
        ],
      },
      { name: "stats", selector: metrics },
      { name: "charts", selector: metrics },
      {
        name: "",
        type: "expandable",
        flatten: true,
        title: "Settings and console access",
        schema: [
          {
            name: "entry_id",
            selector: { config_entry: { integration: "meshcore" } },
          },
          { name: "login_password", selector: { text: { type: "password" } } },
        ],
      },
    ];
  }

  toForm(c) {
    return {
      repeater: c.repeater || "",
      title: c.title || "",
      hours: Number(c.hours) || 24,
      stats: Array.isArray(c.stats) ? c.stats : DEFAULT_STAT_KEYS.slice(),
      charts: Array.isArray(c.charts) ? c.charts : DEFAULT_CHART_KEYS.slice(),
      entry_id: c.entry_id || "",
      login_password: c.login_password ?? "",
    };
  }

  toConfig(d, out) {
    out.type ||= "custom:meshcore-repeater-card";
    // Defaults and empty values are left out to keep the YAML short.
    const set = (key, value, keep) => {
      if (keep) out[key] = value;
      else delete out[key];
    };
    const list = (key, defaults) => {
      const v = (d[key] || []).filter(Boolean);
      set(key, v, v.length && v.join() !== defaults.join());
    };
    set("repeater", String(d.repeater || "").toLowerCase(), d.repeater);
    set("title", d.title, d.title);
    set("hours", Number(d.hours), d.hours && Number(d.hours) !== 24);
    set("entry_id", d.entry_id, d.entry_id);
    set("login_password", d.login_password, d.login_password);
    list("stats", DEFAULT_STAT_KEYS);
    list("charts", DEFAULT_CHART_KEYS);
    return out;
  }
}

if (!customElements.get("meshcore-repeater-card-editor"))
  customElements.define(
    "meshcore-repeater-card-editor",
    MeshcoreRepeaterCardEditor,
  );

// Register with HACS / Lovelace card picker.
window.customCards = window.customCards || [];
if (!window.customCards.some((c) => c.type === "meshcore-repeater-card"))
  window.customCards.push({
    type: "meshcore-repeater-card",
    name: "MeshCore Repeater",
    description: "Live stats and history charts for a single MeshCore repeater",
    preview: false,
    version: REPEATER_CARD_VERSION,
    documentationURL: "https://github.com/RikoDEV/ha-meshcore-cards",
  });
