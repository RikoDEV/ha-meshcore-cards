/**
 * MeshCore Chat Card for Home Assistant
 * Inspired by the MeshCore companion app UI
 *
 * Shipped with the "MeshCore Companion Cards" integration
 * (custom_components/meshcore_cards), which serves this file and loads it in
 * the frontend — no dashboard resource needs to be added.
 *
 * Card YAML config (everything is optional — auto-discovered from binary sensors):
 *   type: custom:meshcore-chat-card
 *   node_name: MattDub                # your own node name (to mark own messages)
 *   device_prefix: b8f68f              # 6-char device pubkey prefix; auto-detected
 *                                      # from binary_sensor.meshcore_*_messages
 *   entry_id: abc123                   # config entry id; only needed with multiple devices
 *   channels:                          # OPTIONAL: override discovered channel names
 *     - idx: 0
 *       name: Public
 *     - idx: 1
 *       name: "#test"
 *   contacts:                          # OPTIONAL: pin DM contacts by pubkey prefix
 *     - pubkey_prefix: fe3af51b24b9
 *       name: MattDub Pocket V2
 *   max_messages: 200                  # messages kept per chat (default 200)
 *   history_hours: 24                  # backlog hours to load from logbook (default 24)
 *   default_pane: chats                # "chats" | "nodes"
 *   compact: false                     # tighter row spacing
 *   max_message_bytes: auto            # "auto" or a UTF-8 byte limit, e.g. 130
 *
 * The same options are editable via the gear icon in the sidebar (companion
 * settings) and via the Lovelace visual editor (getConfigElement).
 *
 * This file also defines <meshcore-panel>: the same UI as a full-page sidebar
 * panel with a URL per view (/meshcore/chats/ch/0, /meshcore/nodes, …). See
 * the MeshcorePanel class below for the panel_custom snippet.
 *
 * Requires meshcore-ha 3.0+ (Home Assistant 2025.6+).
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
  alertBox,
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
  tabs,
} = await import(
  new URL(`meshcore-native.js${new URL(import.meta.url).search}`, import.meta.url)
);

const CHAT_CARD_VERSION = "2.4.0";
console.info(
  `%c MESHCORE-CHAT-CARD %c v${CHAT_CARD_VERSION} `,
  "color:#fff;background:#1976d2;font-weight:700;padding:2px 4px;border-radius:3px 0 0 3px",
  "color:#1976d2;background:#e3f2fd;font-weight:700;padding:2px 4px;border-radius:0 3px 3px 0",
);

const LS_PREFIX = "meshcore-chat-card:";

// MeshCore text messages are limited to 160 bytes by the firmware.
const MC_MAX_TEXT_BYTES = 160;
const utf8Bytes = (s) => new TextEncoder().encode(String(s ?? "")).length;
// "auto" or a positive integer; anything else falls back to "auto".
const parseMaxMessageBytes = (v) => {
  const n = Number(String(v ?? "").trim());
  return Number.isInteger(n) && n > 0 ? n : "auto";
};

const esc = (s) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const COLORS = [
  "#4fc3f7",
  "#81c784",
  "#ffb74d",
  "#f06292",
  "#ce93d8",
  "#80deea",
  "#a5d6a7",
  "#fff176",
  "#ff8a65",
  "#90caf9",
  "#e57373",
  "#4db6ac",
  "#dce775",
  "#ba68c8",
  "#4dd0e1",
];

function colorForName(name) {
  let hash = 0;
  const s = String(name || "");
  for (let i = 0; i < s.length; i++)
    hash = (hash * 31 + s.charCodeAt(i)) & 0xffffffff;
  return COLORS[Math.abs(hash) % COLORS.length];
}

const iconStyle = (color) =>
  `background:${color}22;color:${color};border:1.5px solid ${color}44`;

// When a contact was last heard (epoch seconds), or 0 if there is no telling.
// `lastmod` is stamped by the companion's clock and `last_advert` by the
// sender's, and either can be years off. So lastmod is aged against the
// companion's own idea of "now".
function lastHeard(c, companionTime) {
  const now = Date.now() / 1000;
  const advert = c.last_advert <= now + 300 ? c.last_advert || 0 : 0;
  if (c.lastmod && c.lastmod <= companionTime + 300)
    return Math.min(now, Math.max(now - (companionTime - c.lastmod), advert));
  // Stamped before the companion's clock was set back: only a plausible
  // advert time is left.
  return now - advert < 365 * 86400 ? advert : 0;
}

function relativeTime(ts) {
  if (!ts) return "—";
  const diff = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diff < 60) return `${diff}s`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h`;
  return `${Math.floor(diff / 86400)}d`;
}

function formatTime(ts) {
  return new Date(ts).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
}

// 32-char hex SHA-256 (matches HA's sha256|truncate(32)); falls back to pure-JS on HTTP.
async function sha256Hex32(text) {
  const bytes = _utf8Bytes(text);
  // WebCrypto path — preferred, native code.
  if (typeof crypto !== "undefined" && crypto.subtle && crypto.subtle.digest) {
    try {
      const digest = await crypto.subtle.digest("SHA-256", bytes);
      return _bytesToHex(new Uint8Array(digest)).slice(0, 32);
    } catch (_) {
      // fall through to JS implementation
    }
  }
  return _sha256JsHex(bytes).slice(0, 32);
}

// Fixed key of the firmware's Public channel.
const PUBLIC_CHANNEL_KEY = "8b3387e9c5cdea6ac9e5edbaa115cd72";
const isPublicName = (name) => /^public$/i.test(name);

// Key for a channel that is about to be written to the device. Hashtag keys
// come from the name by design. A private channel must not: anyone who knows
// the name could read it, so it gets the key the user typed or a random one.
// Returns { key, generated }.
async function channelKeyFor(name, typed) {
  const key = String(typed || "").trim().toLowerCase();
  if (name.startsWith("#")) {
    if (key)
      throw new Error("a #hashtag channel takes its key from the name; leave the key empty");
    return { key: await sha256Hex32(name), generated: false };
  }
  if (key) {
    if (!/^[0-9a-f]{32}$/.test(key))
      throw new Error("the key must be 32 hex characters");
    return { key, generated: false };
  }
  if (isPublicName(name)) return { key: PUBLIC_CHANNEL_KEY, generated: false };
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return { key: _bytesToHex(bytes), generated: true };
}

// Quote one argument for the integration's shell-style command parser.
const quoteArg = (v) =>
  `"${String(v ?? "").replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

const TELEMETRY_MODES = [
  [0, "Nobody"],
  [1, "Contacts with permission"],
  [2, "Everyone"],
];

// One-value companion settings, drawn as a select with its own Apply button.
// `cli` settings go through the companion firmware's own CLI (1.18 and later);
// the rest are commands of the meshcore library. A setting the device did not
// report is not shown, so Apply can never overwrite a value nobody has seen.
const DEVICE_SELECTS = [
  {
    section: "radio",
    key: "rxGain",
    label: "RX boost gain",
    cli: "radio.rxgain",
    help: "Boosted receive gain of the radio chip.",
  },
  {
    section: "radio",
    key: "femRxGain",
    label: "External amplifier RX gain",
    cli: "radio.fem.rxgain",
    help: "Receive amplifier in front of the radio chip, on boards that have one.",
  },
  {
    section: "radio",
    key: "cad",
    label: "Listen before transmit (CAD)",
    cli: "cad",
    help: "Checks that the channel is free before sending.",
  },
  {
    section: "location",
    key: "advertLocPolicy",
    label: "Location in adverts",
    command: "set_advert_loc_policy",
    options: [
      [0, "Do not share"],
      [1, "Share"],
    ],
  },
  {
    section: "mesh",
    key: "pathHashMode",
    label: "Path hash mode",
    command: "set_path_hash_mode",
    options: [
      [0, "0 — 1 byte, 256 IDs"],
      [1, "1 — 2 bytes, 65 536 IDs (fw ≥ 1.14)"],
      [2, "2 — 3 bytes, 16 M IDs (fw ≥ 1.14)"],
    ],
    help: "Hash size per hop. Modes 1–2 require fw ≥ 1.14 on all repeaters.",
  },
  {
    section: "mesh",
    key: "multiAcks",
    label: "Extra acknowledgements",
    command: "set_multi_acks",
    options: [
      [0, "Off"],
      [1, "On"],
    ],
    help: "Sends an additional ACK for received direct messages.",
  },
  {
    section: "telemetry",
    key: "telemetryBase",
    label: "Battery and basic telemetry",
    command: "set_telemetry_mode_base",
    options: TELEMETRY_MODES,
  },
  {
    section: "telemetry",
    key: "telemetryLoc",
    label: "Location",
    command: "set_telemetry_mode_loc",
    options: TELEMETRY_MODES,
  },
  {
    section: "telemetry",
    key: "telemetryEnv",
    label: "Environment sensors",
    command: "set_telemetry_mode_env",
    options: TELEMETRY_MODES,
  },
];

// Bits of the companion's auto-add setting (AUTO_ADD_* in the firmware).
const AUTO_ADD_BITS = [
  [0x02, "Companions"],
  [0x04, "Repeaters"],
  [0x08, "Room servers"],
  [0x10, "Sensors"],
  [0x01, "Replace the oldest non-favourite when full"],
];

const MC_MAX_NAME_BYTES = 31;

function _utf8Bytes(str) {
  if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(str);
  // Manual UTF-8 encoder for very old browsers.
  const out = [];
  for (let i = 0; i < str.length; i++) {
    let c = str.charCodeAt(i);
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
    else if (c < 0xd800 || c >= 0xe000) {
      out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
    } else {
      i++;
      c = 0x10000 + (((c & 0x3ff) << 10) | (str.charCodeAt(i) & 0x3ff));
      out.push(
        0xf0 | (c >> 18),
        0x80 | ((c >> 12) & 0x3f),
        0x80 | ((c >> 6) & 0x3f),
        0x80 | (c & 0x3f),
      );
    }
  }
  return new Uint8Array(out);
}

function _bytesToHex(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i++) {
    s += bytes[i].toString(16).padStart(2, "0");
  }
  return s;
}

// Pure-JS SHA-256 — used as a fallback when WebCrypto isn't available
// (i.e. the page is served over plain HTTP from a non-localhost host).
// FIPS 180-4 reference implementation; ~80 lines, no external deps.
function _sha256JsHex(bytes) {
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
    0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
    0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
    0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
    0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
    0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
    0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
    0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
    0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);

  // Pad to a multiple of 64 bytes per the spec.
  const bitLen = bytes.length * 8;
  const padLen = (56 - ((bytes.length + 1) % 64) + 64) % 64;
  const padded = new Uint8Array(bytes.length + 1 + padLen + 8);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  // Length is appended as 64-bit big-endian; bitLen fits in 32 bits for
  // anything we'd hash from a channel name, so the high word is 0.
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 4, bitLen >>> 0, false);

  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c,
    0x1f83d9ab, 0x5be0cd19,
  ]);
  const W = new Uint32Array(64);
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));

  for (let chunk = 0; chunk < padded.length; chunk += 64) {
    for (let i = 0; i < 16; i++) W[i] = view.getUint32(chunk + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(W[i - 15], 7) ^ rotr(W[i - 15], 18) ^ (W[i - 15] >>> 3);
      const s1 = rotr(W[i - 2], 17) ^ rotr(W[i - 2], 19) ^ (W[i - 2] >>> 10);
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[i] + W[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const mj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + mj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0;
    H[1] = (H[1] + b) >>> 0;
    H[2] = (H[2] + c) >>> 0;
    H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0;
    H[5] = (H[5] + f) >>> 0;
    H[6] = (H[6] + g) >>> 0;
    H[7] = (H[7] + h) >>> 0;
  }

  let out = "";
  for (let i = 0; i < 8; i++) out += H[i].toString(16).padStart(8, "0");
  return out;
}

const STYLE = `
  :host {
    --bg:       var(--primary-background-color);
    --bg2:      var(--card-background-color);
    --bg3:      var(--secondary-background-color);
    --bg4:      color-mix(in srgb, var(--primary-color) 7%, transparent);

    --border:   var(--divider-color);

    --text:     var(--primary-text-color);
    --text2:    var(--secondary-text-color);
    --text3:    var(--secondary-text-color);

    --accent:   var(--primary-color);
    --accent-bg: color-mix(in srgb, var(--primary-color) 12%, transparent);

    /* Own-message bubble: soft primary tint */
    --own-bg:   color-mix(in srgb, var(--primary-color) 16%, transparent);
    --own-text: var(--primary-color);

    --online:   var(--success-color);
    --offline:  var(--disabled-text-color);
    --unread:   var(--accent-color, var(--primary-color));

    /* Border radius from HA card theme; falls back to 12px */
    --radius:        var(--ha-card-border-radius,  12px);
    --radius-sm:     8px;
    --bubble-radius: 18px; /* chat bubbles intentionally rounder than the card */

    font-family: var(--ha-font-family-body, Roboto, sans-serif);
    display: block;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }

  .card {
    overflow: hidden;
    display: flex;
    flex-direction: column;
    /* --mcc-card-height is set inline on :host from config.height: a number
       (px) or any CSS length. */
    height: var(--mcc-card-height, 600px);
  }

  /* ── MAIN CONTENT (below tab bar) ── */
  .main-content {
    display: flex;
    flex: 1;
    min-height: 0;
    overflow: hidden;
  }

  /* ── SETTINGS PANEL ── */
  .settings-panel {
    flex: 1;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
  }

  /* ── SIDEBAR ── */
  .sidebar {
    width: clamp(260px, 24%, 340px);
    background: var(--bg2);
    border-right: 1px solid var(--border);
    display: flex;
    flex-direction: column;
    flex-shrink: 0;
  }
  .sidebar-header {
    display: flex;
    align-items: center;
    padding: 12px 4px 4px 12px;
  }
  .sidebar-header .search-input { flex: 1; }
  /* Centred on the 56px field, without the space HA keeps below it. */
  #header-actions { display: flex; position: relative; align-self: flex-start; margin-top: 4px; }
  @keyframes pulse {
    0%, 100% { opacity: 1; transform: scale(1); }
    50%      { opacity: 0.55; transform: scale(0.85); }
  }

  /* Advert popover (anchored under the antenna button) */
  .advert-popover {
    position: absolute;
    top: 100%; right: 0;
    z-index: 40;
    background: var(--bg2);
    border: 1px solid var(--border);
    border-radius: 8px;
    box-shadow: var(--ha-card-box-shadow, 0 8px 24px rgba(0,0,0,0.35));
    width: 220px;
    padding: 10px;
    display: flex; flex-direction: column; gap: 6px;
  }
  .advert-popover h5 {
    font-size: var(--ha-font-size-s, 12px); font-weight: var(--ha-font-weight-medium, 500);
    color: var(--text2);
    margin-bottom: 2px;
  }
  .advert-popover .last-sent {
    color: var(--text3); font-size: var(--ha-font-size-s, 12px); padding: 2px 2px 0;
    border-top: 1px solid var(--border); margin-top: 2px; padding-top: 6px;
  }

  .filter-tabs {
    display: flex;
    gap: 2px;
    padding: 4px 12px 8px;
    border-bottom: 1px solid var(--border);
    white-space: nowrap;
    overflow-x: auto;
    scrollbar-width: none;
  }
  .filter-tab {
    --ha-button-height: 32px;
    --button-height: 32px;
    --mdc-button-horizontal-padding: 8px;
  }

  /* Add-channel inline form */
  .add-form {
    padding: 8px 12px 10px;
    border-bottom: 1px solid var(--border);
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .add-form .hint { color: var(--text3); font-size: var(--ha-font-size-s, 12px); }

  .channel-list {
    flex: 1;
    overflow-y: auto;
    padding: 6px 0;
    scrollbar-width: thin;
    scrollbar-color: var(--border) transparent;
  }
  .channel-item {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 8px 12px;
    cursor: pointer;
    transition: background 0.12s;
    position: relative;
  }
  .channel-item:hover { background: var(--bg3); }
  .channel-item.active { background: var(--bg4); }
  .channel-icon {
    width: 36px;
    height: 36px;
    border-radius: 50%;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: var(--ha-font-size-m, 14px);
    font-weight: var(--ha-font-weight-medium, 500);
    color: #fff;
    flex-shrink: 0;
    position: relative;
  }
  .presence-dot {
    position: absolute;
    bottom: -1px; right: -1px;
    width: 11px; height: 11px;
    border-radius: 50%;
    border: 2px solid var(--bg2);
    background: var(--offline);
  }
  .presence-dot.online { background: var(--online); }
  .channel-info { flex: 1; min-width: 0; }
  .channel-name {
    font-size: var(--ha-font-size-m, 14px);
    font-weight: var(--ha-font-weight-medium, 500);
    color: var(--text);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .channel-sub {
    font-size: var(--ha-font-size-s, 12px);
    color: var(--text3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .channel-sub.node-type { color: var(--text2); font-style: italic; }
  .unread-badge {
    background: var(--unread);
    color: #fff;
    font-size: var(--ha-font-size-s, 12px);
    font-weight: var(--ha-font-weight-medium, 500);
    border-radius: 10px;
    padding: 2px 6px;
    min-width: 18px;
    text-align: center;
    text-shadow: 0 0 2px #000;
  }
  .chat-close {
    display: none;
    background: none;
    border: none;
    color: var(--text3);
    font-size: 17px;
    line-height: 1;
    cursor: pointer;
    padding: 2px 6px;
    border-radius: 4px;
    margin-left: 2px;
    flex-shrink: 0;
  }
  .channel-item:hover .chat-close { display: inline-block; }
  .channel-item .chat-close:hover { color: var(--error-color); background: color-mix(in srgb, var(--error-color) 12%, transparent); }
  .hidden-footer {
    margin: 8px 12px 4px;
    padding: 6px 8px;
    text-align: center;
    color: var(--text3);
    font-size: var(--ha-font-size-s, 12px);
    font-weight: var(--ha-font-weight-medium, 500);
    border: 1px dashed var(--border);
    border-radius: 6px;
    cursor: pointer;
    transition: all 0.15s;
  }
  .hidden-footer:hover { color: var(--accent); border-color: var(--accent); }

  .empty-list {
    padding: 24px 14px;
    color: var(--text3);
    font-size: var(--ha-font-size-s, 12px);
    text-align: center;
    line-height: 1.5;
  }

  /* ── CHAT PANEL ── */
  .chat-panel {
    flex: 1;
    display: flex;
    flex-direction: column;
    min-width: 0;
    position: relative;
  }
  .chat-header {
    min-height: 56px;
    padding: 4px 16px;
    border-bottom: 1px solid var(--border);
    background: var(--bg2);
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0 10px;
  }
  .chat-header-icon {
    width: 32px; height: 32px;
    border-radius: 50%;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: var(--ha-font-size-m, 14px);
    font-weight: var(--ha-font-weight-medium, 500);
    color: #fff;
    flex-shrink: 0;
  }
  .chat-header-info {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-width: 0;
  }
  .chat-header-name {
    font-size: 15px;
    font-weight: var(--ha-font-weight-medium, 500);
    color: var(--text);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  /* ── Scope picker row (channel header) ── */
  /* Sidebar channel scope badge */
  .scope-badge {
    display: inline-block;
    margin-left: 5px;
    font-size: var(--ha-font-size-s, 12px);
    padding: 0 4px;
    border-radius: 6px;
    background: color-mix(in srgb, var(--primary-color) 15%, transparent);
    color: var(--accent);
    vertical-align: middle;
    font-weight: var(--ha-font-weight-medium, 500);
    white-space: nowrap;
  }
  /* Scope chip in message meta footer */
  .meta-scope {
    font-size: var(--ha-font-size-s, 12px);
    padding: 1px 5px;
    border-radius: 6px;
    background: color-mix(in srgb, var(--primary-color) 12%, transparent);
    color: var(--accent);
    white-space: nowrap;
    font-weight: var(--ha-font-weight-medium, 500);
  }
  .chat-header-sub {
    font-size: var(--ha-font-size-s, 12px);
    color: var(--text3);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* Hide the meta footer when the toggle is off */
  :host(.hide-hops) .msg-meta { display: none; }

  .messages-area {
    flex: 1;
    overflow-y: auto;
    padding: 12px 14px;
    display: flex;
    flex-direction: column;
    gap: 4px;
    scrollbar-width: thin;
    scrollbar-color: var(--border) transparent;
  }

  .scroll-to-bottom {
    position: absolute;
    bottom: 72px;
    right: 16px;
    width: 36px; height: 36px;
    border-radius: 50%;
    border: none;
    background: var(--primary-color);
    color: var(--text-primary-color);
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    box-shadow: 0 2px 8px rgba(0,0,0,.3);
    transition: opacity 0.2s, transform 0.2s;
    z-index: 10;
    --mdc-icon-size: 20px;
  }
  .scroll-to-bottom[hidden] { display: none; }
  .scroll-to-bottom:hover { opacity: 0.85; }

  .msg-group { margin-bottom: 6px; }
  .msg-sender {
    font-size: var(--ha-font-size-s, 12px);
    font-weight: var(--ha-font-weight-medium, 500);
    margin-bottom: 3px;
    padding-left: 2px;
  }
  .msg-row {
    display: flex;
    align-items: flex-end;
    gap: 6px;
    margin-bottom: 2px;
  }
  .msg-row.own { flex-direction: row-reverse; }

  .msg-bubble {
    background: var(--bg3);
    border: 1px solid var(--border);
    border-radius: var(--bubble-radius);
    border-bottom-left-radius: 4px;
    padding: 7px 11px;
    font-size: var(--ha-font-size-m, 14px);
    color: var(--text);
    max-width: 75%;
    line-height: 1.45;
    word-break: break-word;
  }
  .msg-bubble .msg-text {
    white-space: pre-wrap;
    word-break: break-word;
  }
  /* Compact delivery tick — shown on own bubbles only when the full
     meta footer is toggled off. Uses ::after so no extra DOM node needed. */
  :host(.hide-hops) .msg-row.own .msg-bubble[data-ack="confirmed"]::after {
    content: "✓";
    display: block;
    font-size: var(--ha-font-size-s, 12px);
    color: var(--accent);
    text-align: right;
    margin-top: 2px;
    line-height: 1;
    opacity: 0.85;
  }
  .msg-row.own .msg-bubble {
    background: var(--own-bg);
    border-color: color-mix(in srgb, var(--primary-color) 40%, transparent);
    color: var(--own-text);
    border-bottom-left-radius: var(--bubble-radius);
    border-bottom-right-radius: 4px;
  }
  .msg-time {
    font-size: var(--ha-font-size-s, 12px);
    color: var(--text3);
    padding: 0 3px;
    flex-shrink: 0;
    white-space: nowrap;
  }
  .msg-row.own .msg-time { text-align: right; }

  /* Inline reply affordance — visible on bubble hover. */
  .msg-row { position: relative; }
  .reply-action, .copy-action {
    background: var(--bg2);
    border: 1px solid var(--border);
    border-radius: 50%;
    width: 22px; height: 22px;
    display: none;
    align-items: center; justify-content: center;
    color: var(--text2);
    cursor: pointer;
    flex-shrink: 0;
    padding: 0;
  }
  .reply-action:hover { color: var(--accent); border-color: var(--accent); }
  .copy-action:hover  { color: var(--success-color); border-color: var(--success-color); }
  .msg-row:hover .reply-action,
  .msg-row:hover .copy-action { display: inline-flex; }

  /* Channel chip — #channelname references inside message text. */
  .channel-chip {
    display: inline-block;
    background: color-mix(in srgb, var(--success-color) 13%, transparent);
    color: var(--success-color);
    border-radius: 4px;
    padding: 0 4px;
    font-size: 0.9em;
    font-weight: var(--ha-font-weight-medium, 500);
    cursor: pointer;
    line-height: 1.4;
  }
  .channel-chip:hover { background: color-mix(in srgb, var(--success-color) 25%, transparent); }

  /* MeshCore mention chip — Android companion's @[NAME] syntax. */
  .mention-chip {
    display: inline-block;
    background: color-mix(in srgb, var(--primary-color) 18%, transparent);
    color: var(--accent);
    border-radius: 4px;
    padding: 0 5px;
    font-weight: var(--ha-font-weight-medium, 500);
    font-size: var(--ha-font-size-s, 12px);
    cursor: pointer;
    line-height: 1.4;
  }
  .mention-chip:hover { background: color-mix(in srgb, var(--primary-color) 32%, transparent); }
  .mention-chip.me {
    background: color-mix(in srgb, var(--warning-color) 22%, transparent);
    color: var(--warning-color);
  }
  .mention-chip.inline { font-weight: var(--ha-font-weight-medium, 500); }

  /* Per-message meta footer (delivery / hop / repeater list) */
  .msg-meta {
    margin-top: 5px;
    padding-top: 4px;
    border-top: 1px dashed color-mix(in srgb, var(--secondary-text-color) 18%, transparent);
    color: var(--text3);
    font-size: var(--ha-font-size-s, 12px);
    line-height: 1.35;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px;
  }
  .msg-meta .meta-icon {
    font-size: var(--ha-font-size-s, 12px);
    margin-right: 1px;
  }
  .msg-meta .meta-rps {
    display: inline-flex;
    flex-wrap: wrap;
    gap: 3px;
    margin-left: 4px;
  }
  .msg-meta .meta-rp {
    background: color-mix(in srgb, var(--secondary-text-color) 14%, transparent);
    color: var(--text2);
    border-radius: 8px;
    padding: 1px 6px;
    font-size: var(--ha-font-size-s, 12px);
    white-space: nowrap;
  }
  .msg-meta .meta-ls {
    border-radius: 8px;
    padding: 1px 6px;
    font-size: var(--ha-font-size-s, 12px);
    white-space: nowrap;
    color: inherit;
    text-decoration: none;
    border: 1px dashed currentColor;
    opacity: 0.75;
  }
  .msg-meta .meta-ls.seen { border-style: solid; opacity: 1; }
  .msg-meta a.meta-ls:hover { text-decoration: underline; }
  .msg-meta .meta-rp.more {
    background: color-mix(in srgb, var(--secondary-text-color) 6%, transparent);
    color: var(--text3);
    cursor: default;
    position: relative;
  }
  .msg-meta .meta-rp.more:hover { color: var(--text2); }
  .meta-rp-overflow {
    display: none;
    position: absolute;
    bottom: calc(100% + 4px);
    left: 0;
    background: var(--bg2);
    border: 1px solid var(--border);
    border-radius: 7px;
    padding: 6px 8px;
    min-width: 120px;
    z-index: 50;
    box-shadow: 0 4px 16px rgba(0,0,0,0.25);
    display: none;
    flex-direction: column;
    gap: 3px;
  }
  .msg-meta .meta-rp.more:hover .meta-rp-overflow {
    display: flex;
  }
  .meta-rp-overflow-item {
    font-size: var(--ha-font-size-s, 12px);
    color: var(--text2);
    padding: 2px 4px;
    border-radius: 4px;
    white-space: nowrap;
  }
  .msg-row.own .msg-meta {
    color: color-mix(in srgb, var(--primary-color) 65%, transparent);
    border-top-color: color-mix(in srgb, var(--primary-color) 20%, transparent);
  }
  .msg-row.own .msg-meta .meta-rp {
    background: color-mix(in srgb, var(--primary-color) 16%, transparent);
    color: var(--own-text);
  }

  /* When a message mentions me, give the bubble a left accent stripe. */
  .msg-row.mentions-me .msg-bubble {
    border-left: 3px solid var(--warning-color);
  }
  .msg-row.mentions-me.own .msg-bubble {
    border-left: 3px solid var(--own-text);
  }

  /* Resend button — appears on own unacknowledged messages */
  .resend-btn {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    margin-top: 5px;
    padding: 2px 8px;
    border-radius: 10px;
    border: 1px solid var(--warning-color);
    background: color-mix(in srgb, var(--warning-color) 10%, transparent);
    color: var(--warning-color);
    font-size: var(--ha-font-size-s, 12px);
    font-weight: var(--ha-font-weight-medium, 500);
    cursor: pointer;
    font-family: inherit;
    transition: background 0.15s;
  }
  .resend-btn:hover {
    background: color-mix(in srgb, var(--warning-color) 22%, transparent);
  }

  /* Reply composer bar above the input */
  .reply-bar {
    display: flex;
    align-items: stretch;
    gap: 0;
    padding: 6px 14px 6px;
    background: var(--bg2);
    border-top: 1px solid var(--border);
  }
  .reply-bar-inner {
    flex: 1;
    display: flex;
    align-items: center;
    gap: 8px;
    background: var(--bg3);
    border: 1px solid var(--border);
    border-left: 3px solid var(--accent);
    border-radius: 6px;
    padding: 5px 8px 5px 10px;
    min-width: 0;
  }
  .reply-bar-icon { color: var(--accent); flex-shrink: 0; }
  .reply-bar-text { flex: 1; min-width: 0; font-size: var(--ha-font-size-s, 12px); line-height: 1.3; }
  .reply-bar-text .who { color: var(--accent); font-weight: var(--ha-font-weight-medium, 500); }
  .reply-bar-text .what {
    color: var(--text2);
    display: block;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .empty-state {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    color: var(--text3);
    gap: 8px;
  }
  .empty-state svg { opacity: 0.3; }
  .empty-state p { font-size: var(--ha-font-size-m, 14px); }

  /* ── AUTOCOMPLETE POPUP ── */
  .autocomplete-popup {
    background: var(--bg2);
    border-top: 1px solid var(--border);
    overflow-y: auto;
    max-height: 192px;
  }
  .autocomplete-popup[hidden] { display: none; }
  .autocomplete-item {
    padding: 7px 14px;
    cursor: pointer;
    font-size: var(--ha-font-size-m, 14px);
    color: var(--text);
    display: flex;
    align-items: center;
    gap: 8px;
    transition: background 0.1s;
  }
  .autocomplete-item:hover,
  .autocomplete-item[aria-selected="true"] {
    background: var(--accent-bg);
    color: var(--accent);
  }
  .autocomplete-item .ac-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .autocomplete-item .ac-hint { font-size: var(--ha-font-size-s, 12px); color: var(--text3); flex-shrink: 0; }

  /* ── INPUT ── */
  .input-area {
    padding: 10px 14px;
    border-top: 1px solid var(--border);
    background: var(--bg2);
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: flex-end;
  }
  .byte-counter {
    flex: 0 0 100%;
    margin-bottom: -4px;
    padding: 0 6px;
    font-size: var(--ha-font-size-s, 12px);
    text-align: right;
    color: var(--text3);
  }
  .byte-counter.over { color: var(--error-color); font-weight: var(--ha-font-weight-medium, 500); }
  .msg-input {
    flex: 1;
    background: var(--bg3);
    border: 1px solid var(--border);
    border-radius: 14px;
    padding: 9px 14px;
    color: var(--text);
    font-size: var(--ha-font-size-m, 14px);
    line-height: 1.45;
    outline: none;
    font-family: inherit;
    resize: none;
    min-height: 38px;
    max-height: 140px;
    overflow-y: auto;
    transition: border-color 0.15s;
  }
  .msg-input::placeholder { color: var(--text3); }
  .msg-input:focus { border-color: var(--accent); }

  .status-dot {
    width: 8px; height: 8px;
    border-radius: 50%;
    background: var(--online);
    margin-left: 6px;
    box-shadow: 0 0 6px var(--online);
  }

  .node-detail {
    flex: 1;
    overflow-y: auto;
    padding: 16px;
    color: var(--text2);
    font-size: var(--ha-font-size-m, 14px);
    line-height: 1.6;
  }
  .node-detail h3 {
    color: var(--text);
    font-size: 15px;
    margin-bottom: 8px;
  }
  .node-detail .kv { display: flex; gap: 8px; }
  .node-detail .kv .k { color: var(--text3); min-width: 110px; }
  .node-detail .kv .v { color: var(--text); word-break: break-all; }
  .node-map-wrap {
    margin-bottom: 14px;
    border: 1px solid var(--divider-color);
    border-radius: 8px;
    overflow: hidden;
    background: var(--secondary-background-color);
  }
  .node-map-title {
    font-size: var(--ha-font-size-s, 12px);
    color: var(--text3);
    padding: 5px 10px 4px;
    border-bottom: 1px solid var(--divider-color);
  }
  .node-map-container { height: 220px; }
  .node-map-container ha-map { display: block; height: 100%; }

  /* ── Settings modal ── */
  .modal-body {
    flex: 1 0 auto;
    padding: 16px;
    color: var(--text2);
    font-size: var(--ha-font-size-m, 14px);
  }
  .modal-footer {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 8px;
    padding: 12px 16px;
    border-top: 1px solid var(--divider-color);
    background: var(--card-background-color, var(--primary-background-color));
    position: sticky;
    bottom: 0;
    z-index: 2;
  }
  .modal-footer .spacer { flex: 1; }
  .saved-pill {
    align-self: center;
    color: var(--success-color);
    font-size: var(--ha-font-size-s, 12px);
    font-weight: var(--ha-font-weight-medium, 500);
    margin-right: 4px;
    animation: saved-fade 3.6s ease-out forwards;
  }
  @keyframes saved-fade {
    0%, 70% { opacity: 1; }
    100% { opacity: 0; }
  }
  .form { display: flex; flex-direction: column; gap: 12px; }
  /* Stretch labels so siblings without a .help line still match the height
     of ones that do, keeping the inputs themselves aligned at the top of
     each cell. align-items:center pushed the inputs down whenever a single
     label in the row had a description below it. */
  .form .row { display: flex; gap: 8px; align-items: stretch; }
  .form-row-actions {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }
  /* Device tab pane */
  .device-pane { gap: 0; padding: 0; }
  .device-section {
    padding: 12px 0;
    border-bottom: 1px solid var(--border);
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .device-section:last-child { border-bottom: none; }
  .device-section-hdr {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .device-section-title {
    font-size: var(--ha-font-size-s, 12px);
    font-weight: var(--ha-font-weight-medium, 500);
    color: var(--accent);
  }
  .device-info-grid {
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .device-info-grid .kv {
    display: flex;
    gap: 8px;
    font-size: var(--ha-font-size-s, 12px);
  }
  .device-info-grid .k {
    color: var(--text3);
    min-width: 100px;
    flex-shrink: 0;
  }
  .device-info-grid .v {
    color: var(--text);
    word-break: break-all;
  }
  .device-pubkey {
    font-family: var(--ha-font-family-code, monospace);
    font-size: var(--ha-font-size-s, 12px);
    cursor: pointer;
  }
  .device-loading {
    font-size: var(--ha-font-size-s, 12px);
    color: var(--text3);
    padding: 4px 0 8px;
  }
  .form .help, .dvc-field .help { color: var(--text3); font-size: var(--ha-font-size-s, 12px); margin-top: 4px; line-height: 1.4; }
  .form hr { border: none; border-top: 1px solid var(--border); margin: 4px 0; }
  .form a { color: var(--accent); }
  /* Narrow layout: one field per line, so labels and help text of different
     lengths can no longer push the inputs of a row out of alignment. */
  :host(.narrow) .form .row { flex-direction: column; gap: 12px; }
  :host(.narrow) .modal-body { padding: 14px 12px; }
  .dvc-field { margin-bottom: 8px; }
  .radio-group + .help { margin-bottom: 8px; }

  /* Stale-channel pill + orphan cleanup section in the modal */
  .list-editor .item.stale {
    border-color: color-mix(in srgb, var(--warning-color) 50%, transparent);
    background: color-mix(in srgb, var(--warning-color) 8%, transparent);
  }
  .list-editor .item.invalid {
    border-color: color-mix(in srgb, var(--error-color) 55%, transparent);
    background: color-mix(in srgb, var(--error-color) 6%, transparent);
  }
  .stale-pill {
    background: color-mix(in srgb, var(--warning-color) 22%, transparent);
    color: var(--warning-color);
    font-size: var(--ha-font-size-s, 12px);
    font-weight: var(--ha-font-weight-medium, 500);
    border-radius: 10px;
    padding: 1px 7px;
    align-self: center;
  }
  .orphan-section { display: flex; flex-direction: column; gap: 8px; }
  .orphan-title {
    font-size: var(--ha-font-size-s, 12px);
    font-weight: var(--ha-font-weight-medium, 500);
    color: var(--text);
  }
  .orphan-list { display: flex; flex-direction: column; gap: 6px; }
  .orphan-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 8px 10px;
  }
  .orphan-name { color: var(--text); font-weight: var(--ha-font-weight-medium, 500); font-size: var(--ha-font-size-m, 14px); }
  .orphan-meta {
    display: block;
    color: var(--text3);
    font-size: var(--ha-font-size-s, 12px);
    margin-top: 1px;
    word-break: break-all;
  }
  .orphan-actions { display: flex; gap: 6px; flex-shrink: 0; }

  /* Contacts tab — device-side add/remove rows */
  .contact-section {
    display: flex; flex-direction: column; gap: 6px;
    margin-bottom: 12px;
  }
  .contact-section .section-head {
    display: flex; justify-content: space-between; align-items: center;
    color: var(--text2);
    font-size: var(--ha-font-size-s, 12px); font-weight: var(--ha-font-weight-medium, 500);
    padding: 0 2px;
  }
  .contact-section .section-head .help { text-transform: none; font-weight: 500; }
  .contact-list {
    display: flex; flex-direction: column; gap: 5px;
    max-height: 420px; overflow-y: auto; scrollbar-width: thin;
  }
  .contact-list > * { flex-shrink: 0; }
  .contact-list-end { height: 1px; }
  .contact-row {
    display: flex; align-items: center; gap: 10px;
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 7px 10px;
  }
  .contact-avatar {
    width: 30px; height: 30px;
    border-radius: 50%;
    display: flex; align-items: center; justify-content: center;
    font-size: var(--ha-font-size-s, 12px); font-weight: var(--ha-font-weight-medium, 500);
    flex-shrink: 0;
  }
  .contact-info { flex: 1; min-width: 0; }
  .contact-name {
    color: var(--text); font-size: var(--ha-font-size-m, 14px); font-weight: var(--ha-font-weight-medium, 500);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .contact-meta {
    color: var(--text3); font-size: var(--ha-font-size-s, 12px);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .contact-meta code {
    color: var(--text2);
    font-family: var(--ha-font-family-code, monospace);
    font-size: var(--ha-font-size-s, 12px);
  }

  /* List editors (channels, contacts) inside settings modal */
  .list-editor { display: flex; flex-direction: column; gap: 6px; }
  .list-editor .item {
    display: flex;
    align-items: center;
    gap: 8px;
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 6px;
  }
  .list-editor .empty {
    color: var(--text3); font-size: var(--ha-font-size-s, 12px); text-align: center; padding: 8px;
  }

  .channel-key { user-select: all; word-break: break-all; }

  .link-banner {
    padding: 7px 12px;
    font-size: var(--ha-font-size-s, 12px);
    font-weight: var(--ha-font-weight-medium, 500);
    text-align: center;
    color: var(--text);
    background: color-mix(in srgb, var(--error-color) 18%, transparent);
    border-bottom: 1px solid color-mix(in srgb, var(--error-color) 50%, transparent);
    flex-shrink: 0;
  }
  .link-banner[hidden] { display: none; }

  .trace { display: flex; flex-direction: column; align-items: flex-start; gap: 8px; margin-top: 10px; }
  .trace .help { color: var(--text3); font-size: var(--ha-font-size-s, 12px); }
  .trace-error { color: var(--error-color); font-size: var(--ha-font-size-s, 12px); }
  .trace-hops { list-style-position: inside; padding: 0; margin: 0; width: 100%; max-width: 420px; }
  .trace-hops li { padding: 4px 0; border-bottom: 1px solid var(--border); font-size: var(--ha-font-size-s, 12px); color: var(--text); }
  .trace-snr { float: right; color: var(--text2); }

  .contact-cleanup {
    display: flex; align-items: center; flex-wrap: wrap; gap: 6px;
    padding: 6px 0; font-size: var(--ha-font-size-s, 12px); color: var(--text2);
  }

  /* Mobile back button — only visible on small screens. */
  .mobile-back { display: none; }

  /* Master / detail layout on phones — show ONE panel at a time so the
     sidebar gets full width (search, filter chips, channel previews are
     all readable instead of being squeezed into a 64 px icon strip). */
  /* Driven by the element's own width (see the ResizeObserver in
     connectedCallback), so it also applies to a narrow dashboard column. */
  /* Keep the card a flex column (its default) so the
     card → main-content → settings-panel height chain stays intact and the
     settings panel can scroll. position:relative is kept as the positioning
     context for the absolutely-positioned chat panel. */
  :host(.narrow) .card { position: relative; }
  :host(.narrow) .sidebar {
    width: 100%; min-width: 0; max-width: 100%;
    border-right: none;
    border-bottom: 1px solid var(--border);
    height: 100%;
  }
  :host(.narrow) .chat-panel {
    position: absolute; inset: 0;
    background: var(--bg);
    transform: translateX(100%);
    transition: transform 0.18s ease-out;
    z-index: 5;
    will-change: transform;
  }
  /* When the route has a chat / node, the host gets the mobile-show-chat
     class and the chat panel slides in over the sidebar. */
  :host(.narrow.mobile-show-chat) .chat-panel { transform: translateX(0); }
  :host(.narrow.mobile-show-chat) .sidebar { visibility: hidden; }

  :host(.narrow) .mobile-back { display: inline-block; }
  :host(.narrow) .chat-header { padding-left: 12px; }


  /* ── Sidebar panel (meshcore-panel) ───────────────────────────── */
  :host(.panel) { height: 100vh; height: 100dvh; }
  :host(.panel) .card {
    height: 100%;
    border: none;
    border-radius: 0;
    box-shadow: none;
  }
  .app-bar {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    flex-shrink: 0;
    padding: var(--safe-area-inset-top, 0px) var(--safe-area-inset-right, 0px) 0
      var(--safe-area-inset-left, 0px);
    background: var(--app-header-background-color, var(--primary-color));
    color: var(--app-header-text-color, var(--text-primary-color));
    border-bottom: var(--app-header-border-bottom, none);
  }
  .app-nav {
    display: flex;
    align-items: center;
    height: var(--header-height, 56px);
    padding-left: 4px;
  }
  .app-back { display: none; }
  .app-title {
    flex: 1 1 auto;
    min-width: 0;
    padding: 0 12px;
    font-size: 20px;
    line-height: var(--header-height, 56px);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .app-tabs { display: flex; align-self: stretch; }
  .app-tab {
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 48px;
    padding: 0 16px;
    color: inherit;
    opacity: 0.7;
    text-decoration: none;
    font-size: var(--ha-font-size-m, 14px);
    font-weight: 500;
    white-space: nowrap;
    border-bottom: 2px solid transparent;
    --mdc-icon-size: 20px;
  }
  .app-tab:hover { opacity: 1; }
  .app-tab.active { opacity: 1; border-bottom-color: currentColor; }
  :host(.panel.narrow) .app-tabs { flex: 1 0 100%; }
  :host(.panel.narrow) .app-tab { flex: 1; justify-content: center; padding: 0 4px; }
  /* The detail pane slides over the list only, so the app bar stays visible
     (in the card it covers the whole card, tab bar included). */
  :host(.panel.narrow) .card { position: static; }
  :host(.panel.narrow) .main-content { position: relative; }
  /* Narrow list → detail step: the app bar turns into a sub-page header. */
  :host(.panel.narrow.subpage) .app-back { display: inline-flex; }
  :host(.panel.narrow.subpage) .app-menu,
  :host(.panel.narrow.subpage) .app-tabs,
  :host(.panel.narrow.subpage) .mobile-back { display: none; }

  /* ── Full-width console input at card bottom ── */
  .card[data-pane="console"] > .input-area {
    flex-shrink: 0;
    padding: 0;
    border-top: none;
  }
  .card[data-pane="console"] .console-input-wrap {
    border-top: none;
    width: 100%;
  }

  /* ── Layout around Home Assistant's own elements ── */
  .top-tabs { background: var(--bg2); }
  .settings-tabs { position: sticky; top: 0; z-index: 2; background: var(--bg2); }
  .add-form-row { display: flex; gap: 8px; }
  .add-form-row > ha-selector { flex: 1; }
  .add-form-row > .idx { flex: 0 0 96px; }
  .add-form-row.end { justify-content: flex-end; }
  .advert-popover .desc { color: var(--text2); font-size: var(--ha-font-size-s, 12px); }
  .advert-btn.broadcasting { animation: pulse 1.2s ease-in-out infinite; }
  .scope-row { order: 1; flex: 1 0 100%; display: flex; align-items: center; padding: 4px 0 8px; }
  .scope-row > ha-selector { flex: 0 1 320px; }
  .hops-toggle.on, .send-btn { color: var(--primary-color); }
  /* 48px button beside a 38px one-line message box */
  .input-area > .send-btn { margin: -5px -8px -5px 0; }
  .send-btn[disabled] { color: var(--disabled-text-color); }
  #link-banner { flex-shrink: 0; }

  .form h3, .device-section-title, .section-head > span:first-child {
    color: var(--primary-text-color);
    font-size: var(--ha-font-size-l, 16px);
    font-weight: var(--ha-font-weight-medium, 500);
  }
  .form .row > ha-selector { flex: 1; }
  .dvc-row, .radio-group { display: flex; align-items: center; gap: 8px; }
  .dvc-row > ha-selector { flex: 1; }
  .radio-group { flex-wrap: wrap; }
  .radio-group > ha-selector { flex: 1 1 130px; }
  .auto-add { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 0 24px; }
  .list-editor .item > ha-selector { flex: 1; }
  .list-editor .item > [name="idx"] { flex: 0 0 96px; }
  .list-editor .add-item { align-self: flex-start; }
  .contact-cleanup > ha-selector { flex: 0 1 280px; }
  :host(.narrow) .list-editor .item.channel { flex-wrap: wrap; }
  :host(.narrow) .list-editor .item.channel > [name="key"] { flex: 1 0 60%; order: 1; }
  :host(.narrow) .mobile-back { display: inline-block; }
`;

class MeshcoreChatCard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._hass = null;
    this._config = {};
    this._messages = {}; // { key: [ {sender, text, ts, own} ] }
    this._unread = {}; // { key: count }
    this._activeKey = null; // active chat OR active node
    this._pane = "chats"; // "chats" | "nodes" | "console" | "settings"
    // Routing. In a dashboard card the route lives in memory (+ localStorage);
    // the sidebar panel subclass sets _routeBase and mirrors it in the URL.
    this._routeBase = null; // e.g. "/meshcore" when running as a panel
    this._currentPath = null; // canonical path of the applied route
    this._detail = false; // narrow layout: detail pane (chat/node) is showing
    this._cameFromList = false; // detail was opened from the list (back = history.back)
    this._lastChatKey = null;
    this._filter = "all"; // chats sub-filter
    this._nodeFilter = "all"; // nodes sub-filter: "all" | "clients" | "repeaters"
    this._search = "";
    this._connReadyHandler = null;
    this._sending = false;
    this._tickInterval = null;
    this._showAddChannel = false;
    this._pendingScrollToBottom = true; // scroll to bottom on very first render
    this._autocomplete = null; // { trigger, items, idx, replaceStart, replaceEnd }
    this._pruneDays = { device: 30, discovered: 30 };
    this._historyLoaded = new Set(); // keys we've fetched logbook history for
    this._historyFrom = new Map(); // key → time to fetch from, if not the full history
    this._discoveredChannels = []; // [{idx, name}]
    this._discoveredContacts = []; // [{pubkey_prefix, name}]
    this._discoveredNodes = []; // [{pubkey_prefix, name, type, online, ...}]
    this._devicePrefix = null; // 6 hex chars used in entity IDs

    this._replyDrafts = {}; // { [chatKey]: {sender, text} } — per-chat reply drafts

    // Channel scope selection
    this._channelScopes = {}; // { 'ch:0': '#pl-mz', ... } — selected scope per channel
    this._availableScopes = []; // known scope names, persisted to localStorage
    this._scopeStateLoaded = false;

    this._settingsTab = "general"; // "general" | "device" | "channels" | "contacts" | "about"
    this._settings = this._loadSettings(); // companion prefs (per-browser)
    this._draftSettings = null; // working copy while modal is open
    this._draftChannels = null;
    this._draftContacts = null;
    this._deviceSettings = {
      loading: false,
      // info
      deviceName: null,
      firmware: null,
      hardware: null,
      publicKey: null,
      connectionType: null,
      // radio
      radioFreq: null,
      radioBw: null,
      radioSf: null,
      radioCr: null,
      txPower: null,
      maxTxPower: null,
      repeat: null,
      rxDelay: null, // thousandths
      airtimeFactor: null, // thousandths
      rxGain: null,
      femRxGain: null,
      cad: null,
      // location
      lat: null,
      lon: null,
      advertLocPolicy: null,
      // mesh
      pathHashMode: null,
      multiAcks: null,
      telemetryBase: null,
      telemetryLoc: null,
      telemetryEnv: null,
      autoAdd: null, // bit mask
      autoAddHops: null,
      customVars: null,
    };

    this._hiddenChats = new Set(this._settings.hidden_chats || []);

    // Advert popover + transmit state.
    this._advertOpen = false;
    this._advertSending = false;
    this._lastAdvertSent = null; // epoch ms

    // Hops/relay meta-footer visibility (toggleable from the chat header).
    // Persisted in companion settings so the choice survives reloads.
    this._showHops = this._settings.show_hops !== false;

    // Console pane state.
    this._consoleLogs = [];
    this._consoleSeq = 0;
    this._consoleSending = false;

    // Region join state (inside Settings > Channels).

    // Outgoing sends keyed by the integration's send_id, so later
    // meshcore_message / meshcore_delivery_update events upgrade the right
    // bubble. Values are the message objects held in this._messages.
    this._sendIndex = new Map();
    // Optional LiteScope lookups: 1-byte channel hashes learnt from rx_log
    // data ({ [channel_idx]: "4A" }) and the pending check timers.
    this._channelHashes = {};
    this._lsTimers = new Set();
    // LiteScope address, set in the integration's options and fetched over
    // the websocket API (see _loadIntegrationConfig).
    this._litescopeUrl = "";
    // Config entry of the companion this card talks to (resolved from the
    // device prefix when not set in config). Used to drop other companions'
    // events and to target service calls.
    this._resolvedEntryId = null;
    // Link between Home Assistant and the companion, from the Node Status
    // sensor and the connected / disconnected events.
    this._linkDown = false;
    this._lastNodeStatus = null;
    // Trace results per node: { [pubkey_prefix]: {busy} | {trace} | {error} }
    this._traces = {};
  }

  setConfig(config) {
    this._config = {
      node_name: config?.node_name || "",
      device_prefix: config?.device_prefix || null,
      entry_id: config?.entry_id || null,
      channels: Array.isArray(config?.channels) ? config.channels : [],
      contacts: Array.isArray(config?.contacts) ? config.contacts : [],
      max_messages: Number(config?.max_messages) || 200,
      history_hours: Number(config?.history_hours) || 24,
      default_pane: config?.default_pane === "nodes" ? "nodes" : "chats",
      compact: !!config?.compact,
      // Card height. Accepts a number (pixels) or any CSS length string,
      // e.g. 800, "800px", "80vh", "100%", "min(80vh, 1000px)". The
      // hardcoded 600px previously couldn't be overridden because the
      // shadow-DOM CSS won out over outer card-mod styles.
      height: config?.height ?? null,
      // Optional LiteScope analyzer (https://github.com/RikoDEV/litescope):
      // whether to resend channel messages nobody observed. The analyzer's
      // URL comes from the integration's configuration.
      litescope_auto_resend: !!config?.litescope_auto_resend,
      litescope_resend_delay: Number(config?.litescope_resend_delay) || 60,
      litescope_max_resends: Number(config?.litescope_max_resends) || 1,
      // Resend too when the longest observed path is shorter than this many
      // hops (0 = only when the message was not seen at all).
      litescope_min_hops: config?.litescope_min_hops ?? 1,
      // Outgoing message size limit in UTF-8 bytes: "auto" or a number.
      max_message_bytes: parseMaxMessageBytes(config?.max_message_bytes),
    };
    if (this._config.device_prefix)
      this._devicePrefix = this._config.device_prefix;
    if (!this._activeKey) this._pane = this._config.default_pane;

    // Companion settings (per-browser localStorage) override card-level config
    // when the user has explicitly set them via the gear icon.
    this._mergeSettingsIntoConfig();
    this._applyHeightVar();
    this._applyHopsVisibility();
    this._renderIfReady();
  }

  // Push the configured height into a custom property on the host element so
  // the shadow-DOM CSS rule `height: var(--mcc-card-height, 600px)` honours it.
  _applyHeightVar() {
    const h = this._config?.height;
    if (h == null || h === "") {
      this.style.removeProperty("--mcc-card-height");
      return;
    }
    // Numbers (or numeric strings like "800") → px. Anything else passes through
    // as a raw CSS length (vh, %, calc(...), etc.).
    const cssVal =
      typeof h === "number" || /^\d+(\.\d+)?$/.test(String(h))
        ? `${parseFloat(h)}px`
        : String(h);
    this.style.setProperty("--mcc-card-height", cssVal);
  }

  // ── Companion settings (per-browser, persisted via localStorage) ───
  _settingsKey() {
    // Per-card-instance namespace: keep multiple cards isolated.
    const k = this._config?.device_prefix || this._devicePrefix || "default";
    return `${LS_PREFIX}${k}`;
  }
  _loadSettings() {
    try {
      const raw = localStorage.getItem(this._settingsKey());
      if (!raw) return {};
      const obj = JSON.parse(raw);
      return obj && typeof obj === "object" ? obj : {};
    } catch (_) {
      return {};
    }
  }
  _saveSettings() {
    try {
      localStorage.setItem(
        this._settingsKey(),
        JSON.stringify(this._settings || {}),
      );
    } catch (_) {}
  }
  _viewStateKey() {
    const k = this._config?.device_prefix || this._devicePrefix || "default";
    return `${LS_PREFIX}${k}:view`;
  }
  _saveViewState() {
    try {
      localStorage.setItem(
        this._viewStateKey(),
        JSON.stringify({
          pane: this._pane === "settings" ? "chats" : this._pane,
          activeKey: this._activeKey,
          filter: this._filter,
          nodeFilter: this._nodeFilter,
        }),
      );
    } catch (_) {}
  }
  _restoreViewState() {
    try {
      const raw = localStorage.getItem(this._viewStateKey());
      if (!raw) return;
      const s = JSON.parse(raw);
      if (!s || typeof s !== "object") return;
      if (
        s.activeKey &&
        (s.activeKey.startsWith("ch:") || s.activeKey.startsWith("dm:"))
      )
        this._lastChatKey = s.activeKey;
      // As a panel the URL decides pane and active chat; only filters and the
      // last-open chat are remembered.
      if (this._routeBase == null) {
        if (s.pane === "chats" || s.pane === "nodes" || s.pane === "console")
          this._pane = s.pane;
        if (s.activeKey) this._activeKey = s.activeKey;
      }
      if (s.filter) this._filter = s.filter;
      if (s.nodeFilter) this._nodeFilter = s.nodeFilter;
    } catch (_) {}
  }

  _consoleHistoryKey() {
    const k = this._config?.device_prefix || this._devicePrefix || "default";
    return `${LS_PREFIX}${k}:console`;
  }

  _scopePfx() {
    return this._config?.device_prefix || this._devicePrefix || null;
  }
  _loadScopeStateIfNeeded() {
    if (this._scopeStateLoaded) return;
    const pfx = this._scopePfx();
    if (!pfx) return;
    this._scopeStateLoaded = true;
    try {
      const cs = localStorage.getItem(`${LS_PREFIX}${pfx}:channel_scopes`);
      const as = localStorage.getItem(`${LS_PREFIX}${pfx}:available_scopes`);
      if (cs) this._channelScopes = JSON.parse(cs);
      if (as) this._availableScopes = JSON.parse(as);
    } catch (_) {}
  }
  _saveScopeState() {
    const pfx = this._scopePfx();
    if (!pfx) return;
    try {
      localStorage.setItem(
        `${LS_PREFIX}${pfx}:channel_scopes`,
        JSON.stringify(this._channelScopes),
      );
      localStorage.setItem(
        `${LS_PREFIX}${pfx}:available_scopes`,
        JSON.stringify(this._availableScopes),
      );
    } catch (_) {}
  }
  _addAvailableScope(scope) {
    if (!scope || this._availableScopes.includes(scope)) return;
    this._availableScopes.push(scope);
    this._saveScopeState();
  }
  _loadConsoleHistory() {
    try {
      const raw = localStorage.getItem(this._consoleHistoryKey());
      if (!raw) return [];
      const arr = JSON.parse(raw);
      return Array.isArray(arr) ? arr : [];
    } catch (_) {
      return [];
    }
  }
  _saveConsoleHistory() {
    try {
      const keep = this._consoleLogs.slice(-50);
      localStorage.setItem(this._consoleHistoryKey(), JSON.stringify(keep));
    } catch (_) {}
  }

  _mergeSettingsIntoConfig() {
    const s = this._settings || {};
    if (s.node_name !== undefined && s.node_name !== "")
      this._config.node_name = s.node_name;
    if (s.device_prefix) {
      this._config.device_prefix = s.device_prefix;
      this._devicePrefix = s.device_prefix;
    }
    if (s.entry_id !== undefined) this._config.entry_id = s.entry_id || null;
    if (typeof s.max_messages === "number" && s.max_messages > 0)
      this._config.max_messages = s.max_messages;
    if (typeof s.history_hours === "number" && s.history_hours > 0)
      this._config.history_hours = s.history_hours;
    if (s.default_pane === "chats" || s.default_pane === "nodes")
      this._config.default_pane = s.default_pane;
    if (typeof s.compact === "boolean") this._config.compact = s.compact;
    if (s.height !== undefined && s.height !== "")
      this._config.height = s.height;
    if (Array.isArray(s.channels)) this._config.channels = s.channels;
    if (Array.isArray(s.contacts)) this._config.contacts = s.contacts;
    if (typeof s.show_hops === "boolean") this._showHops = s.show_hops;
    if (typeof s.litescope_auto_resend === "boolean")
      this._config.litescope_auto_resend = s.litescope_auto_resend;
    if (typeof s.litescope_resend_delay === "number")
      this._config.litescope_resend_delay = s.litescope_resend_delay;
    if (typeof s.litescope_max_resends === "number")
      this._config.litescope_max_resends = s.litescope_max_resends;
    if (typeof s.litescope_min_hops === "number")
      this._config.litescope_min_hops = s.litescope_min_hops;
    if (s.max_message_bytes !== undefined)
      this._config.max_message_bytes = parseMaxMessageBytes(
        s.max_message_bytes,
      );
  }

  set hass(hass) {
    const first = !this._hass;
    this._hass = hass;
    this._discoverFromHass();
    this._updateLinkFromSensor();
    if (first) {
      this._consoleLogs = this._loadConsoleHistory();
      this._consoleSeq = this._consoleLogs.length;
      this._restoreViewState();
      this._subscribe();
      // A card reopens on its list with the last chat remembered (the restored
      // _activeKey is picked up as the fallback); a panel opens what the URL says.
      this._applyRoute(this._pendingRoute || { pane: this._pane }, true);
      this._pendingRoute = null;
      this._tickInterval = setInterval(() => this._renderMessages(), 30000);
      this._loadHistoryForActive();
      // Pull the canonical channel list from the integration. This includes
      // configured channels that have NO binary_sensor yet (no traffic), so
      // freshly-provisioned channels like "#test" appear immediately.
      this._refreshChannelsFromService();
      this._fetchDeviceSettings();
      this._loadIntegrationConfig();
    }
  }

  connectedCallback() {
    loadNative().then((redraw) => {
      if (redraw && this._hass) this._render();
    });
    // Re-render the message list when the tab becomes visible again. Renders are
    // skipped while hidden (see _renderMessages) to avoid the scroll jumping to
    // the top, so we flush the deferred render once the layout is reliable.
    if (!this._visibilityHandler) {
      this._visibilityHandler = () => {
        // Last chance to write before a reload or tab close.
        if (document.hidden && this._hass) this._saveOutbox();
        if (!document.hidden && this._deferredMessageRender) {
          this._deferredMessageRender = false;
          this._renderMessages();
        }
      };
    }
    document.addEventListener("visibilitychange", this._visibilityHandler);
    // Master/detail layout follows the element's own width, not the viewport:
    // a card in a narrow column or a panel beside the HA sidebar both count.
    if (!this._resizeObserver && typeof ResizeObserver !== "undefined") {
      this._resizeObserver = new ResizeObserver((entries) => {
        const w = entries[0]?.contentRect?.width || 0;
        if (w) this.classList.toggle("narrow", w <= 640);
      });
    }
    this._resizeObserver?.observe(this);
    // Back after disconnectedCallback(): HA keeps views and puts them back.
    if (this._hass && !this._connReadyHandler) {
      this._subscribe();
      this._tickInterval ??= setInterval(() => this._renderMessages(), 30000);
      this._loadMissedHistory();
    }
  }

  // Fetches what arrived while the card was off the page.
  _loadMissedHistory() {
    const since = this._detachedAt;
    if (!since || Date.now() - since < 2000) return;
    for (const key of this._historyLoaded) this._historyFrom.set(key, since);
    this._historyLoaded.clear();
    this._loadHistoryForActive();
    this._backfillHistory();
  }

  disconnectedCallback() {
    this._detachedAt = Date.now();
    this._resizeObserver?.disconnect();
    if (this._visibilityHandler) {
      document.removeEventListener("visibilitychange", this._visibilityHandler);
    }
    if (this._connReadyHandler && this._hass) {
      this._hass.connection.removeEventListener(
        "ready",
        this._connReadyHandler,
      );
      this._connReadyHandler = null;
    }
    if (this._unsubscribers) {
      for (const u of this._unsubscribers) {
        try {
          Promise.resolve(u()).catch(() => {});
        } catch (_) {}
      }
      this._unsubscribers = [];
    }
    if (this._tickInterval) {
      clearInterval(this._tickInterval);
      this._tickInterval = null;
    }
    if (this._advertCloseHandler) {
      document.removeEventListener("click", this._advertCloseHandler, true);
      this._advertCloseHandler = null;
    }
    if (this._savedPillTimer) {
      clearTimeout(this._savedPillTimer);
      this._savedPillTimer = null;
    }
    for (const t of this._lsTimers) clearTimeout(t);
    this._lsTimers.clear();
    if (this._outboxTimer) {
      clearTimeout(this._outboxTimer);
      this._outboxTimer = null;
      this._saveOutbox();
    }
  }

  // ── Discovery from hass.states ─────────────────────────────────────
  // Entity label without the companion's device name, which Home Assistant puts
  // in front of it: "MeshCore Me (b8f68f) Alice Messages" → "Alice Messages".
  _stripDeviceName(label, entityId) {
    const text = String(label || "").trim();
    const deviceId = this._hass?.entities?.[entityId]?.device_id;
    const device = this._hass?.devices?.[deviceId];
    for (const name of [device?.name_by_user, device?.name])
      if (name && text.startsWith(name)) return text.slice(name.length).trim();
    return text
      .replace(new RegExp(`^MeshCore .*?\\(${this._devicePrefix}\\)\\s*`), "")
      .trim();
  }

  // Channel or contact name of a `*_messages` entity; "" when it has none.
  _chatNameFromEntity(id, st) {
    return this._stripDeviceName(st?.attributes?.friendly_name, id)
      .replace(/\s*Messages$/i, "")
      .trim();
  }

  _discoverFromHass() {
    if (!this._hass?.states) return;
    const states = this._hass.states;

    // Auto-detect device prefix from any binary_sensor.meshcore_<6hex>_*_messages
    const hadPrefix = !!this._devicePrefix;
    if (!this._devicePrefix) {
      for (const id of Object.keys(states)) {
        const m = id.match(
          /^binary_sensor\.meshcore_([a-f0-9]{6})_.+_messages$/,
        );
        if (m) {
          this._devicePrefix = m[1];
          break;
        }
      }
    }
    if (!this._devicePrefix) return;
    // The constructor reads the default key before HA identifies the radio.
    // Restore sidebar pins from the same per-radio key used at save time.
    if (this._pinsLoadedFor !== this._devicePrefix) {
      this._pinsLoadedFor = this._devicePrefix;
      const { contacts } = this._loadSettings();
      if (Array.isArray(contacts)) {
        this._settings.contacts = contacts;
        this._config.contacts = contacts;
      }
    }
    this._resolveEntryId();
    this._loadScopeStateIfNeeded();
    // If prefix was just discovered and active chat history hasn't loaded yet,
    // kick off the load now (first attempt failed with null entityId).
    if (
      !hadPrefix &&
      this._activeKey &&
      !this._historyLoaded.has(this._activeKey)
    ) {
      this._loadHistoryForActive();
    }

    const dev = this._devicePrefix;
    const channels = [];
    const dmContacts = [];
    const seenChannels = new Set();
    const seenContacts = new Set();

    const channelRe = new RegExp(
      `^binary_sensor\\.meshcore_${dev}_ch_(\\d+)_messages$`,
    );
    const contactRe = new RegExp(
      `^binary_sensor\\.meshcore_${dev}_([a-f0-9]{6,})_messages$`,
    );

    for (const [id, st] of Object.entries(states)) {
      const cm = id.match(channelRe);
      if (cm) {
        const idx = parseInt(cm[1], 10);
        if (seenChannels.has(idx)) continue;
        seenChannels.add(idx);
        const name = this._chatNameFromEntity(id, st);
        // Leftover entity of an unused slot. get_channels adds the channel
        // below if the device does have it.
        if (!name && st.state === "unavailable") continue;
        channels.push({ idx, name: name || `Channel ${idx}`, entity_id: id });
        continue;
      }
      const xm = id.match(contactRe);
      if (xm && !id.match(channelRe)) {
        const pk = xm[1].slice(0, 12);
        if (seenContacts.has(pk)) continue;
        seenContacts.add(pk);
        const name = this._chatNameFromEntity(id, st) || pk.slice(0, 8);
        dmContacts.push({ pubkey_prefix: pk, name, entity_id: id });
      }
    }

    // Merge any channels we already pulled via meshcore.get_channels.
    if (this._serviceChannels) {
      for (const c of this._serviceChannels) {
        const existing = channels.find((x) => x.idx === c.idx);
        if (existing) {
          existing.name = c.name;
        } else {
          channels.push({ idx: c.idx, name: c.name });
        }
      }
    }

    // Merge user-supplied channels (override discovered names if matched)
    // Settings saved by older versions can hold names with the device name in
    // front, so those are cleaned too.
    for (const c of this._config.channels) {
      if (typeof c?.idx !== "number") continue;
      const name = this._stripDeviceName(c.name);
      const existing = channels.find((x) => x.idx === c.idx);
      if (existing) {
        if (name) existing.name = name;
      } else if (name || !c.name)
        channels.push({ idx: c.idx, name: name || `Channel ${c.idx}` });
    }
    // Merge user-supplied contacts
    for (const c of this._config.contacts) {
      if (!c?.pubkey_prefix) continue;
      const pk = c.pubkey_prefix;
      const name = this._stripDeviceName(c.name);
      const existing = dmContacts.find(
        (x) => pk.startsWith(x.pubkey_prefix) || x.pubkey_prefix.startsWith(pk),
      );
      if (existing) {
        if (name) existing.name = name;
      } else
        dmContacts.push({ pubkey_prefix: pk, name: name || pk.slice(0, 8) });
    }

    channels.sort((a, b) => a.idx - b.idx);
    dmContacts.sort((a, b) => a.name.localeCompare(b.name));

    // Filter out chats the user has explicitly closed (× in the sidebar).
    const visibleChannels = channels.filter(
      (c) => !this._hiddenChats.has(`ch:${c.idx}`),
    );
    const visibleContacts = dmContacts.filter(
      (c) => !this._hiddenChats.has(`dm:${c.pubkey_prefix}`),
    );

    const nodes = [];
    for (const [id, st] of Object.entries(states)) {
      if (!id.startsWith("binary_sensor.") || !id.endsWith("_contact"))
        continue;
      const attrs = st.attributes || {};
      if (!attrs.public_key && !attrs.adv_name) continue;
      const pk = (attrs.public_key || "").slice(0, 12);
      if (!pk) continue;
      const advName = (attrs.adv_name || "").trim();
      let name = advName;
      if (!name) {
        const fn = (attrs.friendly_name || "").trim();
        name =
          fn
            .replace(
              /\s*\((Client|Repeater|Room Server|Sensor|Unknown)\)\s*$/i,
              "",
            )
            .trim() || pk.slice(0, 8);
      }
      nodes.push({
        pubkey_prefix: pk,
        name,
        type: attrs.node_type_str || "Unknown",
        online: st.state === "fresh" || st.state === "on",
        added_to_node: attrs.added_to_node !== false,
        last_advert: attrs.last_advert || 0,
        entity_id: id,
        attrs,
      });
    }
    nodes.sort((a, b) => {
      if (a.online !== b.online) return a.online ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    // Keep a "raw" copy so unhide can restore without re-running discovery,
    // but expose only the visible subset to the rest of the card.
    this._allChannels = channels;
    this._discoveredChannels = visibleChannels;
    this._discoveredContacts = visibleContacts;
    this._discoveredNodes = nodes;

    // Init message stores for known keys
    const allKeys = [
      ...visibleChannels.map((c) => `ch:${c.idx}`),
      ...visibleContacts.map((c) => `dm:${c.pubkey_prefix}`),
    ];
    for (const k of allKeys) {
      if (!this._messages[k]) this._messages[k] = [];
      if (!(k in this._unread)) this._unread[k] = 0;
    }

    if (!this._activeKey && this._pane === "chats" && allKeys.length) {
      this._activeKey = allKeys[0];
      this._loadHistoryForActive();
      // If the DOM is already built (e.g. called from _refreshChannelsFromService
      // after first render), update the messages panel immediately rather than
      // waiting for the async history load to call _renderMessages().
      if (this.shadowRoot?.getElementById("messages-area")) {
        this._renderMessages();
        this._renderHeader();
        this._renderInput();
      }
    }
    if (allKeys.some((k) => !this._historyLoaded.has(k) && states[this._entityIdFor(k)]))
      this._backfillHistory();
  }

  _renderIfReady() {
    if (this.shadowRoot && this.shadowRoot.firstChild) this._render();
  }

  _persistHidden() {
    this._settings.hidden_chats = Array.from(this._hiddenChats);
    this._saveSettings();
  }

  _hideChat(key) {
    if (!key || (!key.startsWith("ch:") && !key.startsWith("dm:"))) return;
    this._hiddenChats.add(key);
    this._persistHidden();
    // Drop local message buffer + drafts so re-opening starts clean.
    delete this._messages[key];
    delete this._unread[key];
    delete this._replyDrafts[key];
    this._historyLoaded.delete(key);
    // Re-run discovery so the visible list shrinks and counters update.
    this._discoverFromHass();
    // If we just hid the active chat, jump to the next visible one.
    if (this._activeKey === key) {
      this._activeKey = null;
      if (this._lastChatKey === key) this._lastChatKey = null;
      this._navigate({ pane: "chats" }, { replace: true });
      this._render();
    } else {
      this._renderSidebar();
    }
  }

  _unhideAll() {
    if (!this._hiddenChats.size) return;
    this._hiddenChats.clear();
    this._persistHidden();
    this._discoverFromHass();
    this._renderSidebar();
  }

  _maybeUnhide(key) {
    if (!this._hiddenChats.has(key)) return false;
    // Auto-restore: a hidden chat receiving a new message reappears in the
    // sidebar. Closing is "out of sight" not "muted".
    this._hiddenChats.delete(key);
    this._persistHidden();
    this._discoverFromHass();
    return true;
  }

  // Pull canonical channel list from the integration via the get_channels
  // service. Returns [{channel_idx, channel_name, shared_secret_present}, ...]
  // and lists every configured slot regardless of whether a binary_sensor
  // was created. This is the only reliable source for "#test was just
  // provisioned but no traffic yet" — without it the card can't show or
  // send to that channel.
  async _refreshChannelsFromService() {
    if (!this._hass) return;
    let list = null;
    try {
      const resp = await this._callWithResponse("get_channels");
      if (resp?.error)
        console.debug("meshcore-chat-card: get_channels:", resp.error);
      else list = resp?.channels || null;
    } catch (err) {
      console.debug("meshcore-chat-card: get_channels unavailable:", err);
    }
    if (Array.isArray(list)) {
      this._serviceChannels = list
        .filter(
          (c) =>
            Number.isInteger(c.channel_idx) &&
            c.channel_name &&
            c.channel_name !== "(unused)",
        )
        .map((c) => ({ idx: c.channel_idx, name: c.channel_name }));
    }
    // Re-merge into _discoveredChannels.
    this._discoverFromHass();
    if (this.shadowRoot?.firstChild) this._renderSidebar();
  }

  // Pull the canonical contact list from the integration via meshcore.get_contacts.
  // Returns rows with `added_to_node`, so we can present "on device" vs
  // "discovered" without scraping entity registry. Used by the Contacts tab
  // in the settings modal for add/remove operations.
  async _refreshContactsFromService() {
    if (!this._hass) return;
    let list = null;
    const clock = this._exec("get_time").catch(() => null);
    try {
      const resp = await this._callWithResponse("get_contacts");
      if (resp?.error)
        console.debug("meshcore-chat-card: get_contacts:", resp.error);
      else list = resp?.contacts || null;
    } catch (err) {
      console.debug("meshcore-chat-card: get_contacts unavailable:", err);
    }
    if (Array.isArray(list)) {
      const companionTime = Number((await clock)?.time) || Date.now() / 1000;
      this._serviceContacts = list.map((c) => ({
        pubkey: c.public_key || "",
        pubkey_prefix: c.pubkey_prefix || (c.public_key || "").slice(0, 12),
        name: (c.adv_name || "").trim() || (c.public_key || "").slice(0, 8),
        type: typeof c.type === "number" ? c.type : null,
        added_to_node: c.added_to_node !== false,
        heard: lastHeard(c, companionTime),
        favourite: !!(c.flags & 1),
      }));
      const { compare } = new Intl.Collator();
      this._serviceContacts.sort((a, b) => compare(a.name, b.name));
    }
    if (this._pane === "settings" && this._settingsTab === "contacts") {
      this._renderSettingsPanel();
    }
  }

  async _contactOp(action, pubkeyOrName) {
    if (!this._hass || !pubkeyOrName) return { ok: false, error: "no input" };
    // shlex double-quoting so names with spaces / shell metacharacters round-trip cleanly.
    const safe = `"${String(pubkeyOrName).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
    try {
      await this._exec(`${action}_contact ${safe}`);
      await new Promise((r) => setTimeout(r, 250));
      await this._refreshContactsFromService();
      return { ok: true };
    } catch (err) {
      console.error(`meshcore-chat-card: ${action}_contact failed`, err);
      return {
        ok: false,
        error: err?.message || err?.error || String(err) || "unknown error",
      };
    }
  }
  _addContactToDevice(pk) {
    return this._contactOp("add", pk);
  }
  _removeContactFromDevice(pk) {
    return this._contactOp("remove", pk);
  }

  // Remove discovered contacts from Home Assistant. The radio is not touched.
  // Contacts of one list ("device" or "discovered") not heard for some days.
  // Unknown ages are kept, and so is what the user evidently cares about on
  // the device: favourites, pins, and nodes with their own sensors.
  _staleContacts(kind, days) {
    if (!Number.isInteger(days) || days < 1) return [];
    const limit = Date.now() / 1000 - days * 86400;
    const stale = (this._serviceContacts || []).filter(
      (c) =>
        c.added_to_node === (kind === "device") && c.heard && c.heard < limit,
    );
    if (kind !== "device" || !stale.length) return stale;
    const kept = new Set();
    for (const id of Object.keys(this._hass?.states || {})) {
      const m = id.match(/^sensor\.meshcore_([a-f0-9]{10})_/);
      if (m) kept.add(m[1]);
    }
    const pins = (this._config.contacts || [])
      .map((p) => String(p?.pubkey_prefix || "").toLowerCase())
      .filter(Boolean);
    return stale.filter(
      (c) =>
        !c.favourite &&
        !kept.has(c.pubkey.slice(0, 10)) &&
        !pins.some((p) => c.pubkey.startsWith(p)),
    );
  }

  _pruneLabel(kind) {
    const run = this._pruning;
    if (run?.kind === kind) return `Stop (${run.done} of ${run.total})`;
    const n = this._staleContacts(kind, this._pruneDays[kind]).length;
    return `${kind === "device" ? "Remove" : "Forget"} ${n} stale`;
  }

  _updatePruneButton(kind) {
    const btn = this.shadowRoot?.querySelector(`[data-prune="${kind}"]`);
    if (!btn) return;
    const run = this._pruning;
    btn.textContent = this._pruneLabel(kind);
    btn.disabled = run
      ? run.kind !== kind || run.stop
      : !this._staleContacts(kind, this._pruneDays[kind]).length;
  }

  async _pruneContacts(kind) {
    if (this._pruning) {
      this._pruning.stop = true;
      this._updatePruneButton(kind);
      return;
    }
    const days = this._pruneDays[kind];
    const stale = this._staleContacts(kind, days);
    if (!stale.length) return;
    const n = `${stale.length} contact${stale.length === 1 ? "" : "s"}`;
    if (
      !confirm(
        kind === "device"
          ? `Remove ${n} not heard for ${days} day(s) from the device?\n\nFavourites, sidebar pins and nodes with their own sensors are kept. A removed node stays in the Discovered list, and you can add it again.`
          : `Forget ${n} not heard for ${days} day(s)?\n\nThis also removes their entities from Home Assistant. A forgotten node comes back when it advertises again.`,
      )
    )
      return;
    const run = (this._pruning = {
      kind,
      done: 0,
      total: stale.length,
      stop: false,
    });
    let failed = 0;
    let error = "";
    for (const c of stale) {
      if (run.stop || !this.isConnected) break;
      this._updatePruneButton(kind);
      try {
        if (kind === "device")
          await this._exec(`remove_contact ${quoteArg(c.pubkey)}`);
        else
          await this._hass.callService(
            "meshcore",
            "remove_discovered_contact",
            this._svcData({ pubkey_prefix: c.pubkey }),
            undefined,
            false,
          );
        run.done++;
      } catch (err) {
        failed++;
        error = err?.message || String(err);
        // Most likely the link is gone; don't hammer it.
        if (failed >= 5) break;
      }
      // Every removal updates Home Assistant's entities: leave it some air.
      await new Promise((res) => setTimeout(res, 50));
    }
    this._pruning = null;
    this._contactStatus = {
      cls: failed ? "err" : "ok",
      text:
        `${kind === "device" ? "Removed" : "Forgot"} ${run.done} of ${n}.` +
        (failed ? ` ${failed} failed: ${error}` : ""),
    };
    await this._refreshContactsFromService();
  }

  async _forgetContacts(service, data, doneText) {
    try {
      if (!this._isAdmin)
        throw new Error("This action needs a Home Assistant administrator");
      await this._hass.callService("meshcore", service, this._svcData(data));
      await this._refreshContactsFromService();
      this._contactStatus = {
        cls: "ok",
        text: typeof doneText === "function" ? doneText() : doneText,
      };
    } catch (err) {
      this._contactStatus = {
        cls: "err",
        text: `Could not forget: ${err?.message || err}`,
      };
    }
    if (this._pane === "settings" && this._settingsTab === "contacts")
      this._renderSettingsPanel();
  }

  _nodeTypeLabel(type) {
    switch (type) {
      case 1:
        return "Client";
      case 2:
        return "Repeater";
      case 3:
        return "Room Server";
      case 4:
        return "Sensor";
      default:
        return "Unknown";
    }
  }

  // Resolve a channel idx for the active sidebar key. Sidebar keys are stored
  // as "ch:<idx>" but the user may have typed a stale idx in the modal — if
  // a channel with the discovered name exists at a different idx (because the
  // device renumbered or the user provisioned it elsewhere), prefer the live
  // device idx. Returns the canonical idx or null if no match.
  _resolveChannelIdx(key) {
    if (!key.startsWith("ch:")) return null;
    const stored = parseInt(key.split(":")[1], 10);
    if (!Number.isInteger(stored)) return null;
    const ch = this._discoveredChannels.find((x) => x.idx === stored);
    if (!ch) return stored;
    // If we have a service-truth list and the name is set, double-check by name.
    if (this._serviceChannels && ch.name) {
      const byName = this._serviceChannels.find((s) => s.name === ch.name);
      if (byName && byName.idx !== stored) return byName.idx;
    }
    return stored;
  }

  // ── Live event subscription ───────────────────────────────────────
  _subscribe() {
    if (!this._hass) return;
    this._unsubscribers = this._unsubscribers || [];

    // Re-subscribe automatically when the WS connection reconnects.
    // Only register once; _resubscribe clears stale unsubs then calls _subscribe again.
    if (!this._connReadyHandler) {
      this._connReadyHandler = () => setTimeout(() => this._resubscribe(), 0);
      this._hass.connection.addEventListener("ready", this._connReadyHandler);
    }

    this._hass.connection
      .subscribeEvents((event) => this._handleEvent(event), "meshcore_message")
      .then((unsub) => this._unsubscribers.push(unsub))
      .catch((err) =>
        console.warn("meshcore-chat-card: event subscription failed", err),
      );
    this._hass.connection
      .subscribeEvents(
        (event) => this._handleDeliveryUpdate(event),
        "meshcore_delivery_update",
      )
      .then((unsub) => this._unsubscribers.push(unsub))
      .catch(() => {});
    // meshcore-ha 3.0: accept / failure notifications for our own sends.
    for (const [type, fn] of [
      ["meshcore_message_sent", (e) => this._handleMessageSent(e)],
      ["meshcore_message_send_failed", (e) => this._handleSendFailed(e)],
      ["meshcore_connected", (e) => this._handleLink(e, false)],
      ["meshcore_disconnected", (e) => this._handleLink(e, true)],
    ]) {
      this._hass.connection
        .subscribeEvents(fn, type)
        .then((unsub) => this._unsubscribers.push(unsub))
        .catch(() => {});
    }
  }

  _resubscribe() {
    // Server dropped all subscriptions on reconnect — clear the stale handles
    // and re-subscribe so messages resume without a page refresh.
    this._unsubscribers = [];
    this._subscribe();
    this._loadIntegrationConfig();
  }

  // First sensor of this companion whose ID starts with the given key.
  _companionSensor(key) {
    if (!this._devicePrefix) return null;
    const pfx = `sensor.meshcore_${this._devicePrefix}_${key}`;
    const states = this._hass?.states || {};
    const id = Object.keys(states).find((k) => k.startsWith(pfx));
    return id ? states[id] : null;
  }

  // Follow the sensor only when it changes: the events arrive first, and a
  // state that has not caught up yet must not undo them.
  _updateLinkFromSensor() {
    const status = this._companionSensor("node_status")?.state;
    if (!status || status === "unknown" || status === this._lastNodeStatus)
      return;
    this._lastNodeStatus = status;
    this._setLinkDown(status !== "online");
  }

  _handleLink(event, down) {
    if (this._ownsEvent(event?.data || {})) this._setLinkDown(down);
  }

  _setLinkDown(down) {
    this._linkDown = down;
    const el = this.shadowRoot?.getElementById("link-banner");
    if (el) el.hidden = !down;
  }

  // The companion accepted a message. Tag the optimistic echo with the
  // integration's send_id so every later event for this send finds it, however
  // long the ACK wait or repeat collection takes.
  _handleMessageSent(event) {
    const d = event?.data || {};
    if (!this._ownsEvent(d) || !d.send_id) return;
    let m = this._sendIndex.get(d.send_id);
    if (!m) {
      const type = d.message_type === "channel" ? "ch:" : "dm:";
      m = this._findPendingEcho(type, d.message);
      if (!m) return;
      m.meta.send_id = d.send_id;
      // The timestamp inside the packet; LiteScope reports the same value.
      if (d.send_timestamp) m.meta.send_timestamp = d.send_timestamp;
      this._sendIndex.set(d.send_id, m);
      // Bound the index; sends finish within a minute.
      if (this._sendIndex.size > 100)
        this._sendIndex.delete(this._sendIndex.keys().next().value);
    }
    // Direct messages fire twice: on accept (progressive) and after the ACK wait.
    if (d.message_type === "direct" && !d.progressive) {
      if (typeof d.ack_received === "boolean")
        m.meta.ack_received = d.ack_received;
      if (this._pane === "chats") this._renderMessages();
    }
  }

  // A message never left the companion. The event has no send_id or text, so
  // it is pinned on the newest unconfirmed echo of the same kind.
  _handleSendFailed(event) {
    const d = event?.data || {};
    if (!this._ownsEvent(d)) return;
    const type = d.message_type === "channel" ? "ch:" : "dm:";
    const m = this._findPendingEcho(type, null);
    if (!m) return;
    const reasons = {
      contact_not_found: "Contact is not on the device",
      not_connected: "Companion is not connected",
      rejected: "Rejected by the device",
      send_failed: "Send failed",
      traffic_policy: "Held back by the mesh traffic policy",
      too_long: "Message is too long",
    };
    const why = reasons[d.reason] || d.reason || "Send failed";
    m.meta.progressive = false;
    m.meta.send_error = d.detail ? `${why}: ${d.detail}` : why;
    this._touchOutbox();
    if (this._pane === "chats") this._renderMessages();
  }

  // Newest own echo that no send_id has claimed yet, in chats whose key starts
  // with `type` ("ch:" / "dm:"). `text` narrows the match when known.
  _findPendingEcho(type, text) {
    const cutoff = Date.now() - 60000;
    let best = null;
    for (const [key, arr] of Object.entries(this._messages)) {
      if (!key.startsWith(type)) continue;
      for (let i = arr.length - 1; i >= Math.max(0, arr.length - 8); i--) {
        const m = arr[i];
        if (!m.own || !m.meta?.outgoing || m.meta.send_id || m.meta.send_error)
          continue;
        if (m.ts < cutoff) break;
        if (text != null && m.text !== text) continue;
        if (!best || m.ts > best.ts) best = m;
      }
    }
    return best;
  }

  _handleEvent(event) {
    const d = event?.data || {};
    if (!this._ownsEvent(d)) return;
    const myName = this._myName;
    let key,
      sender,
      text,
      isOwn = false,
      ts = Date.now();

    if (d.timestamp) {
      const parsed = Date.parse(d.timestamp);
      if (!isNaN(parsed)) ts = parsed;
    }

    if (d.message_type === "channel") {
      const chIdx = d.channel_idx ?? 0;
      key = `ch:${chIdx}`;
      // Auto-add if not yet known
      if (!this._discoveredChannels.find((c) => c.idx === chIdx)) {
        this._discoveredChannels.push({
          idx: chIdx,
          name: d.channel || `Channel ${chIdx}`,
        });
        this._discoveredChannels.sort((a, b) => a.idx - b.idx);
      }
      sender = d.sender_name || (d.outgoing ? myName || "Me" : "Unknown");
      text = d.message || "";
      isOwn = !!d.outgoing || (myName && sender === myName);
    } else if (d.message_type === "direct") {
      const prefix = (d.pubkey_prefix || "").substring(0, 12);
      if (!prefix) return;
      let contact = this._discoveredContacts.find(
        (c) =>
          prefix.startsWith(c.pubkey_prefix) ||
          c.pubkey_prefix.startsWith(prefix),
      );
      if (!contact) {
        // Auto-add unknown DM peer
        const fallbackName = d.outgoing
          ? d.receiver_name || prefix.slice(0, 8)
          : d.sender_name || prefix.slice(0, 8);
        contact = { pubkey_prefix: prefix, name: fallbackName };
        this._discoveredContacts.push(contact);
        this._discoveredContacts.sort((a, b) => a.name.localeCompare(b.name));
      }
      key = `dm:${contact.pubkey_prefix}`;
      sender = d.outgoing
        ? myName || d.sender_name || "Me"
        : // Room servers relay posts: name the author, not the room.
          d.author ||
          (d.signature
            ? `Unknown (${String(d.signature).slice(0, 6)})`
            : d.sender_name || contact.name);
      text = d.message || "";
      isOwn = !!d.outgoing;
    } else {
      return;
    }

    // Pull the radio metadata the integration attaches:
    //   • Outgoing channel: rx_log_data (per-repeater RX_LOG entries) +
    //     repeater_count after the final collection pass.
    //   • Outgoing DM: ack_received boolean (true/false/null).
    //   • Incoming DM: hop_count + optional snr.
    //   • Incoming channel: rx_log_data (one entry per heard re-broadcast),
    //     each carrying path_len + path bytes.
    const meta = {
      outgoing: !!d.outgoing,
      message_type: d.message_type,
      ack_received:
        d.ack_received === true
          ? true
          : d.ack_received === false
            ? false
            : null,
      hop_count: typeof d.hop_count === "number" ? d.hop_count : null,
      snr: typeof d.snr === "number" ? d.snr : null,
      rx_log_data: Array.isArray(d.rx_log_data) ? d.rx_log_data : null,
      repeater_count:
        typeof d.repeater_count === "number" ? d.repeater_count : null,
      send_id: d.send_id || null,
    };
    if (d.outgoing && d.message_type === "channel") {
      // 3.0 announces the message on accept and reports repeats afterwards
      // through delivery updates; `collecting` says whether any will follow.
      if (typeof d.collecting === "boolean") meta.progressive = d.collecting;
      if (d.repeats_observable === false) meta.repeats_observable = false;
    }

    // Our own send, already on screen as an optimistic echo: upgrade it in
    // place rather than relying on the text/time de-dup in _appendMessage.
    const echo = d.outgoing && d.send_id && this._sendIndex.get(d.send_id);
    if (echo) {
      // The accept-time snapshot has no repeats or ACK yet; don't let it
      // overwrite anything a faster delivery update already filled in.
      if (meta.ack_received === null) delete meta.ack_received;
      if (meta.progressive && echo.meta.progressive === false)
        delete meta.progressive;
      if (!meta.rx_log_data?.length) delete meta.rx_log_data;
      if (!meta.repeater_count && echo.meta.repeater_count)
        delete meta.repeater_count;
      Object.assign(echo.meta, meta);
      if (key === this._activeKey && this._pane === "chats")
        this._renderMessages();
      return;
    }

    this._learnChannelHashes(d.rx_log_data);

    // Auto-discover scope names from incoming rx_log flood_scope fields.
    if (!d.outgoing && Array.isArray(d.rx_log_data)) {
      this._loadScopeStateIfNeeded();
      for (const entry of d.rx_log_data) {
        if (entry?.flood_scope) this._addAvailableScope(entry.flood_scope);
      }
    }

    this._appendMessage(key, { sender, text, ts, own: isOwn, meta });

    // Auto-restore the chat if it was previously closed via the × button.
    this._maybeUnhide(key);

    if (key !== this._activeKey || this._pane !== "chats") {
      this._unread[key] = (this._unread[key] || 0) + 1;
    }

    if (this._pane === "chats") {
      this._renderSidebarList();
      if (key === this._activeKey) this._renderMessages();
    }
  }

  _appendMessage(key, msg) {
    if (!this._messages[key]) this._messages[key] = [];
    // De-dup against last few entries (logbook + live event can overlap).
    // When a duplicate is found and the incoming message brings new meta
    // (ack_received, rx_log_data, etc.), merge it onto the existing entry
    // so the optimistic local echo gets upgraded with delivery info.
    const arr = this._messages[key];
    for (let i = arr.length - 1; i >= Math.max(0, arr.length - 8); i--) {
      const m = arr[i];
      if (
        m.text === msg.text &&
        m.sender === msg.sender &&
        Math.abs(m.ts - msg.ts) < 5000
      ) {
        if (msg.meta) m.meta = { ...(m.meta || {}), ...msg.meta };
        return;
      }
    }
    arr.push(msg);
    arr.sort((a, b) => a.ts - b.ts);
    const max = this._config.max_messages;
    if (arr.length > max) this._messages[key] = arr.slice(-max);
  }

  // Reverse of _entityIdFor: turn a binary_sensor entity_id back into the
  // chat key used by this card. Used to correlate meshcore_delivery_update
  // events to the right message bubble.
  _keyForEntityId(entityId) {
    if (!entityId || !this._devicePrefix) return null;
    const dev = this._devicePrefix;
    let m = entityId.match(
      new RegExp(`^binary_sensor\\.meshcore_${dev}_ch_(\\d+)_messages$`),
    );
    if (m) return `ch:${parseInt(m[1], 10)}`;
    m = entityId.match(
      new RegExp(`^binary_sensor\\.meshcore_${dev}_([a-f0-9]{6,})_messages$`),
    );
    if (m) {
      const pk6 = m[1].slice(0, 6);
      // Match against discovered DM contacts whose pubkey starts with this 6-byte slice.
      const c = this._discoveredContacts.find((x) =>
        x.pubkey_prefix.startsWith(pk6),
      );
      return c ? `dm:${c.pubkey_prefix}` : `dm:${pk6}`;
    }
    return null;
  }

  // Progressive delivery updates fired by the integration during outgoing
  // channel-message correlation passes (logbook.py:_collect_*). Each one
  // carries the same correlation fields as the original meshcore_message
  // event plus an updated rx_log_data / repeater_count snapshot.
  _handleDeliveryUpdate(event) {
    const d = event?.data || {};
    if (!this._ownsEvent(d)) return;
    this._learnChannelHashes(d.rx_log_data);
    const apply = (m) => {
      m.meta = m.meta || {};
      if (Array.isArray(d.rx_log_data)) m.meta.rx_log_data = d.rx_log_data;
      if (typeof d.repeater_count === "number")
        m.meta.repeater_count = d.repeater_count;
      if (typeof d.ack_received === "boolean")
        m.meta.ack_received = d.ack_received;
      if (d.repeats_observable === false) m.meta.repeats_observable = false;
      // Incoming updates are always progressive; that flag only means
      // "still collecting" on our own sends.
      if (m.own) m.meta.progressive = !!d.progressive;
      if (m.own) this._touchOutbox();
      if (this._pane === "chats") this._renderMessages();
    };

    const bySendId = d.send_id && this._sendIndex.get(d.send_id);
    if (bySendId) return apply(bySendId);

    if (!d.entity_id) return;
    const key = this._keyForEntityId(d.entity_id);
    if (!key) return;
    const arr = this._messages[key];
    if (!arr || !arr.length) return;
    const evTs = d.timestamp ? Date.parse(d.timestamp) : Date.now();
    const text = d.message || "";
    const own = !!d.outgoing;
    // Walk the most-recent few entries and upgrade the matching message.
    // For own messages we don't require sender match: the integration's sender_name
    // may differ from the locally configured node_name (e.g. raw device name vs
    // display alias), causing false misses that leave status stuck on "sending…".
    for (let i = arr.length - 1; i >= Math.max(0, arr.length - 12); i--) {
      const m = arr[i];
      if (!!m.own !== own) continue;
      if (text && m.text !== text) continue;
      if (!own && d.sender_name && m.sender !== d.sender_name) continue;
      if (Math.abs(m.ts - evTs) > 25000) continue;
      return apply(m);
    }
  }

  // ── Logbook history backfill ──────────────────────────────────────
  async _loadHistoryForActive() {
    if (!this._hass || !this._activeKey || this._pane !== "chats") return;
    if (!this._entityIdFor(this._activeKey)) {
      // No entity ID yet (prefix unknown); don't mark as loaded so a retry can succeed.
      if (this.shadowRoot?.getElementById("messages-area"))
        this._renderMessages();
      return;
    }
    await this._loadHistory(this._activeKey);
  }

  // Loads the other chats too, so the list shows their last messages. One
  // request per chat (logbook rows don't say which entity they belong to),
  // one at a time to go easy on the recorder.
  _backfillHistory() {
    if (this._backfillTimer) return;
    this._backfillTimer = setTimeout(async () => {
      try {
        const next = () =>
          this.isConnected &&
          this._chatKeys().find(
            (k) =>
              !this._historyLoaded.has(k) &&
              this._hass.states[this._entityIdFor(k)],
          );
        for (let key = next(); key; key = next()) await this._loadHistory(key);
      } finally {
        this._backfillTimer = null;
      }
    }, 500);
  }

  async _loadHistory(key) {
    const entityId = this._entityIdFor(key);
    if (!entityId || this._historyLoaded.has(key)) return;
    this._historyLoaded.add(key);

    const hours = Math.max(1, this._config.history_hours || 24);
    const start = new Date(
      this._historyFrom.get(key) ?? Date.now() - hours * 3600 * 1000,
    ).toISOString();
    this._historyFrom.delete(key);
    try {
      const events = await this._hass.callWS({
        type: "logbook/get_events",
        start_time: start,
        entity_ids: [entityId],
      });
      // The chat was closed in the meantime.
      if (!Array.isArray(events) || !this._historyLoaded.has(key)) return;
      const myName = this._myName;
      for (const ev of events) {
        // Logbook entries from this integration carry "<channel> Sender: msg"
        // or "Sender: msg". The raw event also contains domain=meshcore.
        if (ev.domain && ev.domain !== "meshcore") continue;
        const raw = ev.message || "";
        if (!raw) continue;
        let sender = "Unknown",
          text = raw;
        // Strip leading <channel> if present
        const stripped = raw.replace(/^<[^>]+>\s*/, "");
        const colon = stripped.indexOf(":");
        if (colon > 0 && colon < 64) {
          sender = stripped.slice(0, colon).trim();
          text = stripped.slice(colon + 1).trim();
        } else {
          text = stripped;
        }
        const ts = ev.when
          ? Math.floor(ev.when * 1000) || Date.parse(ev.when)
          : Date.now();
        const own = !!myName && sender === myName;
        this._appendMessage(key, { sender, text, ts, own });
      }
    } catch (err) {
      // Older HA versions: try the history fallback
      console.debug(
        "meshcore-chat-card: logbook fetch failed, history disabled:",
        err,
      );
    }
    // The logbook only has the text; put back what we knew about our own
    // messages (delivery state, errors) so e.g. Resend survives a reload.
    this._restoreOutbox(key);
    // Only update the UI if the user is still looking at this channel.
    if (key === this._activeKey) {
      this._renderMessages();
      this._renderHeader();
    }
    if (this._pane === "chats" && this.shadowRoot?.firstChild)
      this._renderSidebarList();
  }

  // ── Outbox: delivery state of our own messages, kept across reloads ──
  // The logbook history carries no delivery information, so without this a
  // reload would turn "no relays heard" (with its Resend button) into a plain
  // bubble, and drop messages that failed to send altogether.
  _outboxKey() {
    const k = this._config?.device_prefix || this._devicePrefix || "default";
    return `${LS_PREFIX}${k}:outbox`;
  }

  // Debounced; called whenever an own message's meta may have changed.
  _touchOutbox() {
    if (this._outboxTimer) return;
    this._outboxTimer = setTimeout(() => {
      this._outboxTimer = null;
      this._saveOutbox();
    }, 400);
  }

  _saveOutbox() {
    const cutoff = Date.now() - 48 * 3600 * 1000;
    const rows = [];
    for (const [key, arr] of Object.entries(this._messages)) {
      for (const m of arr) {
        if (!m.own || !m.meta?.outgoing || m.ts < cutoff) continue;
        const meta = { ...m.meta };
        // Keep only what the status line needs from each heard copy.
        if (Array.isArray(meta.rx_log_data))
          meta.rx_log_data = meta.rx_log_data.slice(0, 20).map((e) => ({
            path: e.path,
            path_len: e.path_len,
            path_hash_size: e.path_hash_size,
            path_nodes: e.path_nodes,
            flood_scope: e.flood_scope,
          }));
        rows.push({ k: key, s: m.sender, t: m.text, ts: m.ts, m: meta });
      }
    }
    rows.sort((a, b) => a.ts - b.ts);
    try {
      // Chats whose stored rows have not been merged back in this session are
      // not fully in memory; keep those rows instead of overwriting them.
      const restored = this._outboxRestored || new Set();
      const kept = this._readOutbox().filter(
        (r) => !restored.has(r.k) && r.ts >= cutoff,
      );
      localStorage.setItem(
        this._outboxKey(),
        JSON.stringify([...kept, ...rows].slice(-80)),
      );
    } catch (_) {}
  }

  _readOutbox() {
    try {
      const rows = JSON.parse(localStorage.getItem(this._outboxKey()) || "[]");
      return Array.isArray(rows) ? rows.filter((r) => r && r.k && r.m) : [];
    } catch (_) {
      return [];
    }
  }

  _restoreOutbox(key) {
    const arr = this._messages[key] || (this._messages[key] = []);
    const horizon =
      Date.now() - Math.max(1, this._config.history_hours || 24) * 3600 * 1000;
    let added = false;
    for (const r of this._readOutbox()) {
      if (r.k !== key || typeof r.t !== "string" || r.ts < horizon) continue;
      const meta = { ...r.m };
      // Whatever was still in flight when the page went away is over by now.
      if (Date.now() - r.ts > 30000) meta.progressive = false;
      if (meta.ls?.state === "checking") delete meta.ls;
      if (meta.ls?.state === "resent")
        meta.ls = { ...meta.ls, state: "unseen", resent: true }; // 2.2.0 format
      // The logbook entry of a direct message is written after the ACK wait,
      // so allow a generous gap between it and the stored send time.
      // Our name in the logbook can differ from the one the echo used, so in
      // a direct chat anything not from the peer counts as ours.
      const peer = key.startsWith("dm:") ? this._channelName(key) : null;
      const match = arr.find(
        (m) =>
          m.text === r.t &&
          Math.abs(m.ts - r.ts) < 30000 &&
          (m.own ||
            m.sender === r.s ||
            (peer !== null && m.sender !== peer) ||
            Math.abs(m.ts - r.ts) < 3000),
      );
      if (match) {
        // Already carries live state from this session: leave it alone.
        if (match.meta?.outgoing) continue;
        match.own = true;
        match.meta = meta;
      } else {
        // Not in the logbook (e.g. it never left the companion).
        arr.push({ sender: r.s, text: r.t, ts: r.ts, own: true, meta });
        added = true;
      }
    }
    if (added) arr.sort((a, b) => a.ts - b.ts);
    (this._outboxRestored || (this._outboxRestored = new Set())).add(key);
  }

  // ── Reply / mention helpers ───────────────────────────────────────
  // MeshCore mention syntax: @[NAME] body — bracketed form survives spaces.
  _parseMention(text) {
    if (!text) return { mention: null, body: "" };
    const s = String(text);
    const m = s.match(/^\s*@\[([^\]]{1,64})\]\s*/);
    if (!m) return { mention: null, body: s };
    return { mention: { name: m[1].trim() }, body: s.slice(m[0].length) };
  }

  _buildReplyText(reply, body) {
    if (!reply || !reply.sender) return body;
    if (this._myName && reply.sender === this._myName) return body;
    return `@[${reply.sender}] ${body}`;
  }

  _setReply(key, msg) {
    if (!msg || msg.sender === "system") return;
    this._replyDrafts[key] = {
      sender: msg.sender || "",
      text: msg.text || "",
      ts: msg.ts || Date.now(),
    };
    this._renderInput();
    // Focus the composer so the user can type immediately.
    setTimeout(() => {
      const inp = this.shadowRoot.querySelector(".msg-input");
      if (inp) inp.focus();
    }, 0);
  }

  _clearReply(key) {
    if (key in this._replyDrafts) {
      delete this._replyDrafts[key];
      this._renderInput();
    }
  }

  _entityIdFor(key) {
    if (!this._devicePrefix) return null;
    const dev = this._devicePrefix;
    if (key.startsWith("ch:")) {
      const idx = key.split(":")[1];
      return `binary_sensor.meshcore_${dev}_ch_${idx}_messages`;
    }
    if (key.startsWith("dm:")) {
      const pk = key.split(":")[1].slice(0, 6);
      return `binary_sensor.meshcore_${dev}_${pk}_messages`;
    }
    return null;
  }

  // Build service call data, automatically injecting entry_id when configured.
  _svcData(base = {}) {
    const entryId = this._entryId;
    return entryId ? { ...base, entry_id: entryId } : base;
  }

  get _entryId() {
    return this._config.entry_id || this._resolvedEntryId || null;
  }

  // execute_command and the contact services are admin-only in meshcore-ha 3.0.
  get _isAdmin() {
    return this._hass?.user?.is_admin !== false;
  }

  // Find the config entry that owns this companion's entities, so a card with
  // only a device prefix still works when several companions are set up.
  _resolveEntryId() {
    if (this._config.entry_id || this._resolvedEntryId) return;
    const dev = this._devicePrefix;
    const ents = this._hass?.entities;
    const devices = this._hass?.devices;
    if (!dev || !ents || !devices) return;
    const pfx = `binary_sensor.meshcore_${dev}_`;
    for (const id of Object.keys(ents)) {
      if (!id.startsWith(pfx) || !id.endsWith("_messages")) continue;
      const entryId = devices[ents[id].device_id]?.config_entries?.[0];
      if (entryId) {
        this._resolvedEntryId = entryId;
        return;
      }
    }
  }

  // True when a meshcore_* event belongs to this card's companion. 3.0 puts
  // entry_id on every event; older releases only allow the entity_id check.
  _ownsEvent(d) {
    const mine = this._entryId;
    if (mine && d.entry_id) return d.entry_id === mine;
    if (d.entity_id && this._devicePrefix)
      return d.entity_id.startsWith(
        `binary_sensor.meshcore_${this._devicePrefix}_`,
      );
    return true;
  }

  // Call a response-returning meshcore service and hand back its payload.
  async _callWithResponse(service, data = {}) {
    const r = await this._hass.callService(
      "meshcore",
      service,
      this._svcData(data),
      undefined,
      false,
      true,
    );
    return r?.response ?? null;
  }

  // Run one companion command. Rejects for non-admins up front, and turns the
  // integration's error-shaped responses ({error: "rejected", …}) into throws
  // so callers don't report a refused command as success.
  async _exec(command) {
    if (!this._hass) throw new Error("Not connected to Home Assistant");
    if (!this._isAdmin)
      throw new Error("This action needs a Home Assistant administrator");
    const resp = await this._callWithResponse("execute_command", { command });
    if (resp && typeof resp === "object" && resp.error) {
      const why =
        resp.code_string || resp.reason || resp.message || resp.error_code;
      const e = new Error(
        why != null ? `${resp.error} (${why})` : String(resp.error),
      );
      e.response = resp;
      throw e;
    }
    return resp;
  }

  // Run a command of the companion firmware's own CLI. It reports failures as
  // plain reply text.
  async _execCli(text) {
    const resp = await this._exec(`run_cli_command ${quoteArg(text)}`);
    const reply = String(resp?.text ?? "").trim();
    if (!reply || /^(err|unknown)/i.test(reply))
      throw new Error(reply || "No reply from the companion");
    return reply.replace(/^>\s*/, "");
  }

  // Everything the companion can report about its own settings. Local queries
  // only, nothing is sent over the mesh. Values it can't report are left out.
  async _readCompanionSettings() {
    const ask = (c) => this._exec(c).then((v) => v || {}).catch(() => ({}));
    const [self, info, tuning, autoAdd, vars] = await Promise.all([
      ask("send_appstart"),
      ask("send_device_query"),
      ask("get_tuning"),
      ask("get_autoadd_config"),
      ask("get_custom_vars"),
    ]);
    const out = {
      deviceName: self.name,
      firmware: info.ver,
      hardware: info.model,
      publicKey: self.public_key,
      radioFreq: self.radio_freq,
      radioBw: self.radio_bw,
      radioSf: self.radio_sf,
      radioCr: self.radio_cr,
      txPower: self.tx_power,
      maxTxPower: self.max_tx_power,
      repeat: info.repeat,
      rxDelay: tuning.rx_delay,
      airtimeFactor: tuning.airtime_factor,
      lat: self.adv_lat,
      lon: self.adv_lon,
      advertLocPolicy: self.adv_loc_policy,
      pathHashMode: info.path_hash_mode,
      multiAcks: self.multi_acks,
      telemetryBase: self.telemetry_mode_base,
      telemetryLoc: self.telemetry_mode_loc,
      telemetryEnv: self.telemetry_mode_env,
      autoAdd: autoAdd.config,
      autoAddHops: autoAdd.max_hops,
    };
    // An empty result comes back as {event, command}.
    if (vars.event !== "custom_vars" && Object.keys(vars).length)
      out.customVars = vars;
    if (info["fw ver"] >= 14)
      await Promise.all(
        DEVICE_SELECTS.filter((d) => d.cli).map(async (d) => {
          const v = await this._execCli(`get ${d.cli}`).catch(() => null);
          if (v === "on" || v === "off") out[d.key] = v;
        }),
      );
    for (const k of Object.keys(out)) if (out[k] == null) delete out[k];
    return out;
  }

  // UTF-8 byte limit for the message being composed in `key` ("auto" derives
  // it from the firmware's 160-byte text limit, minus the "<name>: " prefix
  // the companion adds to channel messages).
  _byteLimit(key) {
    const v = parseMaxMessageBytes(this._config.max_message_bytes);
    if (v !== "auto") return v;
    if (key && key.startsWith("ch:"))
      return Math.max(1, MC_MAX_TEXT_BYTES - utf8Bytes(this._myName) - 2);
    return MC_MAX_TEXT_BYTES;
  }

  // Bytes and limit of the complete outgoing message (reply prefix included).
  _composerBytes(inputEl) {
    const key = this._activeKey;
    const body = (inputEl?.value || "").trim();
    const reply = this._replyDrafts[key] || null;
    const used = body ? utf8Bytes(this._buildReplyText(reply, body)) : 0;
    return { used, limit: this._byteLimit(key), empty: !body };
  }

  _updateByteCounter() {
    const input = this.shadowRoot.querySelector(".msg-input");
    const counter = this.shadowRoot.querySelector(".byte-counter");
    const btn = this.shadowRoot.querySelector(".send-btn");
    if (!input || !counter) return;
    const { used, limit } = this._composerBytes(input);
    const over = used > limit;
    counter.textContent = over
      ? `${used} / ${limit} bytes — message too long`
      : `${used} / ${limit} bytes`;
    counter.classList.toggle("over", over);
    if (btn) {
      btn.disabled = over || !!this._sending;
      btn.title = over ? "Message exceeds the byte limit" : "Send";
    }
  }

  get _myName() {
    return this._deviceSettings.deviceName ?? this._config.node_name ?? "";
  }

  // ── Sending ───────────────────────────────────────────────────────
  async _sendMessage() {
    const input = this.shadowRoot.querySelector(".msg-input");
    const userText = input?.value?.trim();
    if (
      !userText ||
      this._sending ||
      !this._activeKey ||
      this._pane !== "chats"
    )
      return;

    if (this._composerBytes(input).used > this._byteLimit(this._activeKey)) {
      this._updateByteCounter();
      return;
    }

    this._sending = true;
    const btn = this.shadowRoot.querySelector(".send-btn");
    if (btn) btn.disabled = true;

    const key = this._activeKey;
    // Apply reply context (prepended quote line) to the wire payload.
    const replyDraft = this._replyDrafts[key] || null;
    const text = this._buildReplyText(replyDraft, userText);
    let serviceCall;

    if (key.startsWith("ch:")) {
      const chIdx = this._resolveChannelIdx(key);
      if (!Number.isInteger(chIdx)) {
        this._sending = false;
        if (btn) btn.disabled = false;
        this._appendMessage(key, {
          sender: "system",
          text: "⚠ Channel not configured on the device. Open settings → Channels and click 'Apply to device'.",
          ts: Date.now(),
          own: false,
        });
        this._renderMessages();
        return;
      }
      // Pre-flight check: only block if a FRESH get_channels confirms the idx
      // really isn't on the device. The cached _serviceChannels may simply be
      // stale (e.g. a channel was just provisioned and our cache wasn't
      // refreshed yet) — refusing on stale data caused false negatives.
      const cachedMissing =
        this._serviceChannels &&
        this._serviceChannels.length &&
        !this._serviceChannels.find((c) => c.idx === chIdx);
      if (cachedMissing) {
        await this._refreshChannelsFromService();
        const stillMissing =
          this._serviceChannels &&
          this._serviceChannels.length &&
          !this._serviceChannels.find((c) => c.idx === chIdx);
        if (stillMissing) {
          this._sending = false;
          if (btn) btn.disabled = false;
          const ch = this._discoveredChannels.find((c) => c.idx === chIdx);
          const label = ch?.name
            ? `"${ch.name}" (idx ${chIdx})`
            : `idx ${chIdx}`;
          this._appendMessage(key, {
            sender: "system",
            text: `⚠ Channel ${label} is not provisioned on the device. Open settings → Channels and click 'Apply to device' to create it.`,
            ts: Date.now(),
            own: false,
          });
          this._renderMessages();
          return;
        }
      }
      const scope = this._channelScopes[key] || undefined;
      serviceCall = this._hass.callService(
        "meshcore",
        "send_channel_message",
        this._svcData({
          channel_idx: chIdx,
          message: text,
          ...(scope ? { scope } : {}),
        }),
      );
    } else if (key.startsWith("dm:")) {
      const prefix = key.split(":")[1];
      serviceCall = this._hass.callService(
        "meshcore",
        "send_message",
        this._svcData({ pubkey_prefix: prefix, message: text }),
      );
    } else {
      this._sending = false;
      if (btn) btn.disabled = false;
      return;
    }

    // Optimistic local echo. Carry initial meta so the status footer renders
    // immediately ("sending…" for channels, "↑ sent" for DMs) without waiting
    // for a delivery update event.
    const echoMeta = key.startsWith("ch:")
      ? {
          outgoing: true,
          message_type: "channel",
          progressive: true,
          repeater_count: null,
        }
      : key.startsWith("dm:")
        ? { outgoing: true, message_type: "direct", ack_received: null }
        : null;
    const echo = {
      sender: this._myName || "Me",
      text,
      ts: Date.now(),
      own: true,
      meta: echoMeta,
    };
    this._appendMessage(key, echo);
    this._litescopeTrack(key, echo);
    if (input) {
      input.value = "";
      input.style.height = "auto";
    }
    this._dismissAutocomplete();
    // Reply has been consumed — drop the draft and re-render the input area
    // so the reply-bar disappears.
    if (replyDraft) {
      delete this._replyDrafts[key];
      this._renderInput();
    }
    this._renderMessages();
    this._renderSidebarList();

    const echoText = text;
    const echoTs = Date.now();
    serviceCall
      .catch((err) => {
        console.error("meshcore-chat-card: send failed", err);
        // Mark the optimistic echo as failed; the error shows under the bubble.
        // A traffic-policy refusal also fires meshcore_message_send_failed, but
        // the service error carries the wait time, so it wins here.
        const arr = this._messages[key] || [];
        let marked = false;
        for (let i = arr.length - 1; i >= Math.max(0, arr.length - 4); i--) {
          const m = arr[i];
          if (m.own && m.text === echoText && Math.abs(m.ts - echoTs) < 8000) {
            m.meta = m.meta || {};
            m.meta.progressive = false;
            m.meta.send_error = err?.message || String(err);
            marked = true;
            break;
          }
        }
        if (!marked)
          this._appendMessage(key, {
            sender: "system",
            text: `⚠ Send failed: ${err?.message || err}`,
            ts: Date.now(),
            own: false,
          });
        this._renderMessages();
      })
      .finally(() => {
        this._sending = false;
        if (btn) btn.disabled = false;
        const input2 = this.shadowRoot.querySelector(".msg-input");
        if (input2) input2.focus();
        this._updateByteCounter();
        // If no final delivery update arrives, clear "sending…" so the status
        // doesn't stay stuck. Repeat collection runs for up to 20s.
        if (key.startsWith("ch:")) {
          setTimeout(() => {
            const arr2 = this._messages[key] || [];
            for (
              let i = arr2.length - 1;
              i >= Math.max(0, arr2.length - 4);
              i--
            ) {
              const m = arr2[i];
              if (
                m.own &&
                m.text === echoText &&
                Math.abs(m.ts - echoTs) < 8000
              ) {
                if (m.meta?.progressive) {
                  m.meta.progressive = false;
                  if (key === this._activeKey) this._renderMessages();
                }
                break;
              }
            }
          }, 25000);
        }
      });
  }

  // Resend an existing message that was not received by any repeater / ACK'd.
  // Creates a fresh outgoing echo so delivery tracking starts over.
  // `attempt` counts automatic resends (0 = sent by the user).
  async _resendMessage(key, msg, attempt = 0) {
    if (!this._hass || !key || !msg?.text) return;
    const text = msg.text;
    let serviceCall;
    if (key.startsWith("ch:")) {
      const chIdx = this._resolveChannelIdx(key);
      if (!Number.isInteger(chIdx)) return;
      const scope = this._channelScopes[key] || undefined;
      serviceCall = this._hass.callService(
        "meshcore",
        "send_channel_message",
        this._svcData({
          channel_idx: chIdx,
          message: text,
          ...(scope ? { scope } : {}),
        }),
      );
    } else if (key.startsWith("dm:")) {
      const prefix = key.split(":")[1];
      serviceCall = this._hass.callService(
        "meshcore",
        "send_message",
        this._svcData({ pubkey_prefix: prefix, message: text }),
      );
    } else {
      return;
    }
    const echoTs = Date.now();
    const echoMeta = key.startsWith("ch:")
      ? {
          outgoing: true,
          message_type: "channel",
          progressive: true,
          repeater_count: null,
        }
      : { outgoing: true, message_type: "direct", ack_received: null };
    if (attempt) echoMeta.auto_resend = attempt;
    const echo = {
      sender: this._config.node_name || "Me",
      text,
      ts: echoTs,
      own: true,
      meta: echoMeta,
    };
    this._appendMessage(key, echo);
    this._litescopeTrack(key, echo, attempt);
    this._renderMessages();
    serviceCall
      .catch((err) => {
        console.error("meshcore-chat-card: resend failed", err);
        echo.meta.progressive = false;
        echo.meta.send_error = err?.message || String(err);
        if (key === this._activeKey) this._renderMessages();
      })
      .finally(() => {
        if (key.startsWith("ch:")) {
          setTimeout(() => {
            const arr = this._messages[key] || [];
            for (
              let i = arr.length - 1;
              i >= Math.max(0, arr.length - 4);
              i--
            ) {
              const m = arr[i];
              if (
                m.own &&
                m.text === text &&
                Math.abs(m.ts - echoTs) < 8000 &&
                m.meta?.progressive
              ) {
                m.meta.progressive = false;
                if (key === this._activeKey) this._renderMessages();
                break;
              }
            }
          }, 25000);
        }
      });
  }

  // ── LiteScope (optional) ──────────────────────────────────────────
  // LiteScope is a self-hosted MeshCore analyzer fed by observer nodes. When
  // a URL is configured, every channel message we send is looked up there to
  // show how far it really got: how many observers heard it, the longest hop
  // path and the regions reached. Optionally a message that no observer and
  // no repeater heard is sent again.
  // Settings that live in the meshcore_cards integration (one config entry
  // per companion): currently the LiteScope URL. Picks the entry of this
  // card's companion, else any entry that has a URL.
  async _loadIntegrationConfig() {
    if (!this._hass) return;
    try {
      const resp = await this._hass.callWS({ type: "meshcore_cards/config" });
      const entries = Array.isArray(resp?.entries) ? resp.entries : [];
      const mine =
        entries.find((e) => e.companion_entry_id === this._entryId) ||
        entries.find((e) => e.litescope_url);
      this._litescopeUrl = mine?.litescope_url || "";
    } catch (err) {
      console.debug("meshcore-chat-card: integration config unavailable:", err);
      this._litescopeUrl = "";
    }
    if (this._pane === "settings" && this._settingsTab === "general")
      this._renderSettingsPanel();
  }

  get _ls() {
    const c = this._config;
    const url = String(this._litescopeUrl || "")
      .trim()
      .replace(/\/+$/, "");
    if (!/^https?:\/\//i.test(url)) return null;
    const minHops = Number(c.litescope_min_hops);
    return {
      url,
      auto: !!c.litescope_auto_resend,
      delay: Math.max(20, Math.min(600, Number(c.litescope_resend_delay) || 60)),
      max: Math.max(1, Math.min(3, Number(c.litescope_max_resends) || 1)),
      minHops: Number.isFinite(minHops) ? Math.max(0, Math.min(10, minHops)) : 1,
    };
  }

  _learnChannelHashes(rxLogData) {
    if (!Array.isArray(rxLogData)) return;
    for (const e of rxLogData) {
      if (e?.channel_hash && Number.isInteger(e.channel_idx))
        this._channelHashes[e.channel_idx] = String(e.channel_hash).toUpperCase();
    }
  }

  // 1-byte channel hash LiteScope files messages under: first byte of
  // sha256(channel secret). Known from traffic, or derived for the public
  // channel and #hashtag channels (whose secret is sha256(name)[:16]).
  async _litescopeChannelHash(idx) {
    if (this._channelHashes[idx]) return this._channelHashes[idx];
    const all = [...(this._allChannels || []), ...(this._serviceChannels || [])];
    const name = String(all.find((c) => c.idx === idx)?.name || "").trim();
    let secretHex = null;
    if (isPublicName(name)) secretHex = PUBLIC_CHANNEL_KEY;
    else if (name.startsWith("#")) secretHex = await sha256Hex32(name);
    if (!secretHex) return null;
    const bytes = new Uint8Array(
      secretHex.match(/../g).map((h) => parseInt(h, 16)),
    );
    const hash = _sha256JsHex(bytes).slice(0, 2).toUpperCase();
    this._channelHashes[idx] = hash;
    return hash;
  }

  // Find our message among the channel's recent packets on LiteScope.
  // Returns the packet summary, or null when LiteScope has not seen it.
  async _litescopeLookup(key, m) {
    const ls = this._ls;
    const idx = this._resolveChannelIdx(key);
    const chHash = await this._litescopeChannelHash(idx);
    if (!chHash) throw new Error("Channel hash not known yet");
    const resp = await fetch(
      `${ls.url}/api/channels/${chHash}/messages?limit=50&hours=1`,
      { signal: AbortSignal.timeout(8000) },
    );
    if (!resp.ok) throw new Error(`LiteScope answered HTTP ${resp.status}`);
    const list = await resp.json();
    if (!Array.isArray(list)) throw new Error("Unexpected LiteScope response");

    const names = [this._myName, this._config.node_name, m.sender]
      .filter(Boolean)
      .map((n) => String(n).toLowerCase());
    const text = m.text.trim();
    let best = null;
    let readable = 0;
    for (const p of list) {
      const d = p?.decoded || {};
      if (d.decryptionStatus && d.decryptionStatus !== "decrypted") continue;
      readable++;
      const t = String(d.text || "").trim();
      if (t !== text && !t.endsWith(`: ${text}`)) continue;
      const sameStamp =
        m.meta.send_timestamp &&
        d.sender_timestamp &&
        Math.abs(d.sender_timestamp - m.meta.send_timestamp) <= 2;
      if (!sameStamp) {
        // No packet timestamp to compare: fall back to sender name + time.
        if (!names.includes(String(d.sender || "").toLowerCase())) continue;
        const seen = Date.parse(p.firstSeen);
        if (seen && Math.abs(seen - m.ts) > 120000) continue;
      }
      if (!best || sameStamp || (p.obsCount || 0) > (best.obsCount || 0))
        best = p;
      if (sameStamp) break;
    }
    if (!best && list.length && !readable)
      throw new Error("LiteScope has no key for this channel");
    return best;
  }

  // Schedule LiteScope checks for a channel message we just sent. Propagation
  // keeps growing for a while, so it is polled a few times; with auto-resend
  // on, the last check (after the configured delay) decides.
  _litescopeTrack(key, m, attempt = 0) {
    const ls = this._ls;
    if (!ls || !key.startsWith("ch:") || !m?.meta) return;
    m.meta.ls = { state: "checking" };
    const steps = [8, 20, 45, 90].filter((sec) => !ls.auto || sec < ls.delay);
    if (ls.auto) steps.push(ls.delay);
    steps.forEach((sec, i) => {
      const timer = setTimeout(() => {
        this._lsTimers.delete(timer);
        this._litescopeCheck(key, m, attempt, i === steps.length - 1);
      }, sec * 1000);
      this._lsTimers.add(timer);
    });
  }

  async _litescopeCheck(key, m, attempt, final) {
    const ls = this._ls;
    const st = m.meta.ls;
    if (!ls || !st || st.resent) return;
    if (m.meta.send_error) {
      delete m.meta.ls;
      return;
    }
    try {
      const hit = await this._litescopeLookup(key, m);
      if (hit) {
        Object.assign(st, {
          state: "seen",
          obs: hit.obsCount || 0,
          hops: hit.maxHops || 0,
          regions: Array.isArray(hit.regions) ? hit.regions : [],
          hash: hit.hash,
        });
      } else if (st.state !== "seen") {
        st.state = final ? "unseen" : "checking";
      }
    } catch (err) {
      // Unreachable or undecodable: no verdict, so never a reason to resend.
      if (st.state !== "seen") {
        st.state = final ? "error" : "checking";
        st.error = err?.message || String(err);
      }
    }

    // Auto-resend only on positive evidence from a LiteScope answer: either
    // nobody got the message, or it did not travel the configured number of
    // hops. A repeat the companion heard itself proves one hop.
    if (
      final &&
      ls.auto &&
      !m.meta.send_error &&
      attempt < ls.max &&
      this._litescopeFellShort(m.meta)
    ) {
      st.resent = true;
      this._resendMessage(key, m, attempt + 1);
    }
    this._touchOutbox();
    if (key === this._activeKey && this._pane === "chats")
      this._renderMessages();
  }

  // True when LiteScope answered and the message got nowhere, or not as far
  // as `litescope_min_hops` asks for.
  _litescopeFellShort(m) {
    const ls = this._ls;
    const st = m.ls;
    if (!ls || !st || (st.state !== "seen" && st.state !== "unseen"))
      return false;
    const heardLocally =
      m.repeater_count > 0 || (m.rx_log_data || []).length > 0;
    if (st.state === "unseen" && !heardLocally) return true;
    const hops = Math.max(
      st.state === "seen" ? st.hops || 0 : 0,
      heardLocally ? 1 : 0,
    );
    return hops < ls.minHops;
  }

  // Chip under an own channel message with the LiteScope verdict.
  _renderLitescopeChip(m) {
    const st = m.ls;
    const ls = this._ls;
    if (!st || !ls) return "";
    if (st.state === "seen") {
      const hops = `${st.hops} hop${st.hops === 1 ? "" : "s"}`;
      const obs = `${st.obs} observer${st.obs === 1 ? "" : "s"}`;
      const where = st.regions.length ? ` · ${st.regions.join(", ")}` : "";
      const href = `${ls.url}/packets/${encodeURIComponent(st.hash)}/trace`;
      const again = st.resent ? " · resent" : "";
      const why = st.resent
        ? ` It travelled fewer than ${ls.minHops} hop${ls.minHops === 1 ? "" : "s"}, so it was sent again.`
        : "";
      return ` <a class="meta-ls seen" href="${esc(href)}" target="_blank" rel="noopener noreferrer" title="Seen on LiteScope by ${esc(obs)}, longest path ${esc(hops)}${esc(where)}.${esc(why)} Open packet trace.">🔭 ${esc(obs)} · ${esc(hops)}${again}</a>`;
    }
    if (st.state === "checking")
      return ` <span class="meta-ls" title="Looking for this message on LiteScope">🔭 checking…</span>`;
    if (st.state === "unseen")
      return st.resent
        ? ` <span class="meta-ls" title="No LiteScope observer heard this message, so it was sent again">🔭 not seen · resent</span>`
        : ` <span class="meta-ls" title="No LiteScope observer heard this message">🔭 not seen</span>`;
    return ` <span class="meta-ls" title="${esc(st.error || "LiteScope lookup failed")}">🔭 unavailable</span>`;
  }

  // ── Console pane ──────────────────────────────────────────────────────────

  _renderConsoleLog(el) {
    el.className = "console-log";
    if (!this._consoleLogs.length) {
      el.innerHTML = `<div class="console-empty">No commands yet.<br>Type a MeshCore command below and press Enter.<br><span style="opacity:0.55">e.g. <code>send_advert</code> · <code>reset_path &lt;pubkey_prefix&gt;</code></span></div>`;
      return;
    }
    renderConsoleEntries(el, this._consoleLogs);
    el.scrollTop = el.scrollHeight;
  }

  _renderConsoleInput(el) {
    el.style.display = "";
    const existingInput = el.querySelector(".console-input");
    const savedText = existingInput ? existingInput.value : "";
    el.innerHTML = `
      <div class="console-input-wrap">
        <span class="console-prompt-label">&gt;</span>
        <input class="console-input" placeholder="Enter MeshCore command…" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" data-bwignore />
        ${button("Run", 'class="console-send-btn"', { kind: "primary", disabled: this._consoleSending })}
      </div>`;
    const input = el.querySelector(".console-input");
    const btn = el.querySelector(".console-send-btn");
    if (savedText) input.value = savedText;
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        this._sendCommand(input.value.trim());
      }
    });
    btn.addEventListener("click", () => this._sendCommand(input.value.trim()));
  }

  async _sendCommand(cmd) {
    if (!cmd || this._consoleSending || !this._hass) return;
    const id = ++this._consoleSeq;
    const entry = { id, cmd, status: "pending", error: null, ts: Date.now() };
    this._consoleLogs.push(entry);
    this._consoleSending = true;
    this._renderMessages();
    this._renderHeader();
    const inputEl = this.shadowRoot.querySelector(".console-input");
    if (inputEl) inputEl.value = "";
    const btnEl = this.shadowRoot.querySelector(".console-send-btn");
    if (btnEl) btnEl.disabled = true;

    try {
      const raw = await this._exec(cmd);
      entry.status = "ok";
      if (raw != null) {
        entry.output =
          typeof raw === "string"
            ? raw
            : (raw.output ??
              raw.response ??
              raw.result ??
              raw.message ??
              JSON.stringify(raw, null, 2));
      }
    } catch (err) {
      entry.status = "err";
      const msg = err?.message || String(err);
      entry.error = msg.includes("NoneType")
        ? "Unknown or unsupported command"
        : /unauthorized/i.test(msg)
          ? "This action needs a Home Assistant administrator"
          : msg;
      if (err?.response)
        entry.output = JSON.stringify(err.response, null, 2);
    } finally {
      this._consoleSending = false;
      this._saveConsoleHistory();
      this._renderMessages();
      this._renderHeader();
      this._renderInput();
    }
  }

  // Channel management: create / set a channel via execute_command set_channel.
  async _addChannel(idx, name, typedKey) {
    if (!this._hass) return;
    const trimmed = String(name || "").trim();
    if (!trimmed) return;
    if (!Number.isInteger(idx) || idx < 0 || idx > 255) return;
    try {
      const { key: secret, generated } = await channelKeyFor(trimmed, typedKey);
      await this._exec(`set_channel ${idx} ${quoteArg(trimmed)} ${secret}`);
      // Optimistic local insertion so it appears immediately
      const existing = this._discoveredChannels.find((c) => c.idx === idx);
      if (existing) existing.name = trimmed;
      else this._discoveredChannels.push({ idx, name: trimmed });
      this._discoveredChannels.sort((a, b) => a.idx - b.idx);
      const key = `ch:${idx}`;
      if (!this._messages[key]) this._messages[key] = [];
      if (!(key in this._unread)) this._unread[key] = 0;
      this._showAddChannel = false;
      // Shown once, in memory only; Settings → Channels can show it again.
      if (generated)
        this._appendMessage(key, {
          sender: "system",
          text: `Private channel created with a random key: ${secret} — others need this name and key to join. Share it over a secure channel.`,
          ts: Date.now(),
          own: false,
        });
      this._navigate({ pane: "chats", key });
      this._renderSidebar();
      // Re-pull canonical channel list so subsequent sends see the new idx.
      this._refreshChannelsFromService();
    } catch (err) {
      console.error("meshcore-chat-card: set_channel failed", err);
      alert(`Failed to set channel ${idx}: ${err?.message || err}`);
    }
  }

  // Read a channel's key from the device (administrators only).
  async _readChannelKey(idx) {
    const resp = await this._exec(`get_channel ${idx}`);
    const key = String(resp?.channel_secret ?? "").toLowerCase();
    if (!/^[0-9a-f]{32}$/.test(key))
      throw new Error("the device did not return the channel key");
    return key;
  }

  // ── Routing ───────────────────────────────────────────────────────
  // A route is { pane, key?, tab? }:
  //   /chats            chat list (wide layouts also show the last-open chat)
  //   /chats/ch/<idx>   a channel          /chats/dm/<pubkey>   a direct chat
  //   /nodes            node list          /nodes/<pubkey>      node detail
  //   /console          command console
  //   /settings/<tab>   general | device | channels | contacts | about
  _routeToPath(route) {
    const { pane, key, tab } = route;
    if (pane === "settings") return `/settings/${tab || "general"}`;
    if (pane === "console") return "/console";
    if (pane === "nodes")
      return key ? `/nodes/${encodeURIComponent(key.slice(5))}` : "/nodes";
    if (key) {
      const [kind, id] = [key.slice(0, 2), key.slice(3)];
      return `/chats/${kind}/${encodeURIComponent(id)}`;
    }
    return "/chats";
  }

  _parsePath(path) {
    const seg = String(path || "")
      .split("/")
      .filter(Boolean)
      .map((x) => {
        try {
          return decodeURIComponent(x);
        } catch (_) {
          return x;
        }
      });
    const pane = seg[0];
    if (pane === "settings") return { pane, tab: seg[1] || "general" };
    if (pane === "console") return { pane };
    if (pane === "nodes")
      return { pane, key: seg[1] ? `node:${seg[1]}` : null };
    if (pane === "chats") {
      const ok = (seg[1] === "ch" || seg[1] === "dm") && seg[2];
      return { pane, key: ok ? `${seg[1]}:${seg[2]}` : null };
    }
    return null;
  }

  // The only way to move between views. Updates the URL when running as a
  // panel, then applies the route.
  _navigate(route, { replace = false } = {}) {
    if (
      !replace &&
      route.key &&
      !this._detail &&
      route.pane === this._pane
    )
      this._cameFromList = true;
    if (this._routeBase != null) {
      const url = this._routeBase + this._routeToPath(route);
      if (url !== window.location.pathname) {
        if (replace) window.history.replaceState(null, "", url);
        else window.history.pushState(null, "", url);
        // Home Assistant's router listens for this to refresh `route`.
        window.dispatchEvent(
          new CustomEvent("location-changed", { detail: { replace } }),
        );
      }
    }
    this._applyRoute(route);
  }

  // Single place that turns a route into view state and renders the delta.
  _applyRoute(route, force = false) {
    const PANES = ["chats", "nodes", "console", "settings"];
    const TABS = ["general", "device", "channels", "contacts", "about"];
    const pane = PANES.includes(route?.pane)
      ? route.pane
      : this._config.default_pane || "chats";
    const prevPane = this._pane;
    const prevKey = this._activeKey;
    const prevTab = this._settingsTab;
    const paneChanged = pane !== prevPane;

    let key = null;
    if (pane === "chats") {
      const keys = this._chatKeys();
      const keep = (k) => (k && keys.includes(k) ? k : null);
      key =
        route.key ||
        (!paneChanged && keep(prevKey)) ||
        keep(this._lastChatKey) ||
        keys[0] ||
        null;
    } else if (pane === "nodes") {
      key =
        route.key ||
        (!paneChanged && prevKey?.startsWith("node:") ? prevKey : null) ||
        (this._discoveredNodes[0]
          ? `node:${this._discoveredNodes[0].pubkey_prefix}`
          : null);
    }

    this._pane = pane;
    this._activeKey = key;
    if (pane === "settings")
      this._settingsTab = TABS.includes(route.tab) ? route.tab : "general";
    this._detail = pane === "console" || !!route.key;
    if (!this._detail) this._cameFromList = false;
    if (pane === "chats" && key) {
      this._lastChatKey = key;
      this._unread[key] = 0;
    }
    this._currentPath = this._routeToPath({
      pane,
      key: route?.key ? key : null,
      tab: this._settingsTab,
    });
    // Narrow layout: slide the detail pane over the list. `subpage` marks a
    // real list → detail step (the panel swaps its menu button for "back").
    this.classList.toggle("mobile-show-chat", this._detail);
    this.classList.toggle(
      "subpage",
      this._detail && (pane === "chats" || pane === "nodes"),
    );
    this._saveViewState();

    if (!this._hass || (!this.shadowRoot.firstChild && !force)) return;

    if (paneChanged || force) {
      if (prevPane === "settings" && pane !== "settings") this._leaveSettings();
      if (pane === "settings" && (paneChanged || !this._draftSettings))
        this._enterSettings();
      this._pendingScrollToBottom = true;
      this._render();
      if (pane === "settings") this._fetchDeviceSettings();
      else this._loadHistoryForActive();
    } else if (pane === "settings") {
      if (this._settingsTab !== prevTab) {
        if (this._settingsTab === "contacts") this._refreshContactsFromService();
        if (this._settingsTab === "device") this._fetchDeviceSettings();
        this._renderSettingsPanel();
      }
    } else if (key !== prevKey) {
      this._pendingScrollToBottom = true; // always land at the bottom when opening a chat
      this._renderSidebarList();
      this._renderHeader();
      this._renderMessages();
      this._renderInput();
      this._loadHistoryForActive();
    }
  }

  // Narrow-layout "back": detail → list.
  _goBack() {
    if (this._pane === "console") {
      // The console has no list route; just reveal its command list.
      this.classList.remove("mobile-show-chat");
      return;
    }
    if (this._routeBase != null && this._cameFromList) {
      this._cameFromList = false;
      window.history.back();
      return;
    }
    this._navigate({ pane: this._pane }, { replace: this._routeBase != null });
  }

  _selectKey(key) {
    const pane = key.startsWith("node:") ? "nodes" : "chats";
    // Moving between chats replaces the history entry; opening one from the
    // list pushes, so "back" returns to the list.
    this._navigate(
      { pane, key },
      { replace: this._detail && pane === this._pane },
    );
  }

  _setPane(pane) {
    if (this._pane === pane) return;
    this._navigate({ pane });
  }

  _enterSettings() {
    this._applyStatus = null;
    this._refreshContactsFromService();
    this._draftSettings = {
      node_name: this._settings.node_name ?? this._config.node_name ?? "",
      device_prefix:
        this._settings.device_prefix ??
        this._config.device_prefix ??
        this._devicePrefix ??
        "",
      entry_id: this._settings.entry_id ?? this._config.entry_id ?? "",
      max_messages:
        this._settings.max_messages ?? this._config.max_messages ?? 200,
      history_hours:
        this._settings.history_hours ?? this._config.history_hours ?? 24,
      default_pane:
        this._settings.default_pane ?? this._config.default_pane ?? "chats",
      compact: this._settings.compact ?? this._config.compact ?? false,
      height: this._settings.height ?? this._config.height ?? "",
      show_hops: this._showHops,
      max_repeaters: this._settings.max_repeaters ?? 4,
      litescope_auto_resend: !!this._config.litescope_auto_resend,
      litescope_resend_delay: this._config.litescope_resend_delay || 60,
      litescope_max_resends: this._config.litescope_max_resends || 1,
      litescope_min_hops: this._config.litescope_min_hops ?? 1,
      max_message_bytes: this._config.max_message_bytes ?? "auto",
    };
    this._draftChannels = this._settings.channels?.length
      ? this._settings.channels
          .map((c) => ({ ...c, name: this._stripDeviceName(c.name) }))
          .filter((c) => c.name)
      : this._discoveredChannels.map((c) => ({ idx: c.idx, name: c.name }));
    this._draftContacts = this._settings.contacts?.length
      ? this._settings.contacts.map((c) => ({
          ...c,
          name: this._stripDeviceName(c.name) || c.pubkey_prefix.slice(0, 8),
        }))
      : this._discoveredContacts.map((c) => ({
          pubkey_prefix: c.pubkey_prefix,
          name: c.name,
        }));
    this._knownChannelIdxsAtOpen = new Set(
      this._discoveredChannels.map((c) => c.idx),
    );
  }

  _leaveSettings() {
    this._draftSettings = null;
    this._draftChannels = null;
    this._draftContacts = null;
  }

  // ── Display helpers ───────────────────────────────────────────────
  _chatKeys() {
    return [
      ...this._discoveredChannels.map((c) => `ch:${c.idx}`),
      ...this._discoveredContacts.map((c) => `dm:${c.pubkey_prefix}`),
    ];
  }

  _channelIcon(key) {
    if (key.startsWith("ch:")) {
      // For named channels with leading "#" use the hash as icon; otherwise idx.
      const idx = parseInt(key.split(":")[1], 10);
      const ch = this._discoveredChannels.find((c) => c.idx === idx);
      if (ch?.name?.startsWith("#")) return "#";
      return `#${idx}`;
    }
    if (key.startsWith("dm:")) {
      const name = this._channelName(key);
      const initials = name
        .split(/\s+/)
        .map((w) => w[0])
        .filter(Boolean)
        .slice(0, 2)
        .join("");
      return initials.toUpperCase() || "DM";
    }
    if (key.startsWith("node:")) {
      const pk = key.split(":")[1];
      const node = this._discoveredNodes.find((n) => n.pubkey_prefix === pk);
      const name = node?.name || pk.slice(0, 6);
      return (name[0] || "?").toUpperCase();
    }
    return "?";
  }

  _channelName(key) {
    if (key.startsWith("ch:")) {
      const idx = parseInt(key.split(":")[1], 10);
      const ch = this._discoveredChannels.find((c) => c.idx === idx);
      return ch?.name || `Channel ${idx}`;
    }
    if (key.startsWith("dm:")) {
      const prefix = key.split(":")[1];
      const c = this._discoveredContacts.find(
        (x) => x.pubkey_prefix === prefix,
      );
      return c?.name || prefix.substring(0, 8);
    }
    if (key.startsWith("node:")) {
      const pk = key.split(":")[1];
      const node = this._discoveredNodes.find((n) => n.pubkey_prefix === pk);
      return node?.name || pk.slice(0, 8);
    }
    return key;
  }

  _filteredChatKeys() {
    const all = this._chatKeys();
    const q = this._search.toLowerCase();
    return all.filter((key) => {
      if (this._filter === "channels" && !key.startsWith("ch:")) return false;
      if (this._filter === "dms" && !key.startsWith("dm:")) return false;
      if (this._filter === "unread" && !this._unread[key]) return false;
      if (q && !this._channelName(key).toLowerCase().includes(q)) return false;
      return true;
    });
  }

  _filteredNodes() {
    const q = this._search.toLowerCase();
    const f = this._nodeFilter;
    return this._discoveredNodes.filter((n) => {
      const t = (n.type || "").toLowerCase();
      if (f === "repeaters" && !t.includes("repeater")) return false;
      if (f === "clients" && t.includes("repeater")) return false;
      if (
        q &&
        !(n.name || "").toLowerCase().includes(q) &&
        !(n.pubkey_prefix || "").toLowerCase().includes(q)
      )
        return false;
      return true;
    });
  }

  // ── Rendering ─────────────────────────────────────────────────────
  _render() {
    const shadow = this.shadowRoot;
    const p = this._pane;
    const unread = Object.values(this._unread).reduce((a, b) => a + b, 0);
    const onSettings = p === "settings";
    const onConsole = p === "console";
    shadow.innerHTML = `<style>${NATIVE_STYLE}${CONSOLE_STYLE}${STYLE}</style><ha-card class="card" data-pane="${p}">
      ${this._renderTopBar(unread)}
      ${alertBox("warning", "Companion is not connected. Messages cannot be sent or received.", `id="link-banner" role="status"${this._linkDown ? "" : " hidden"}`)}
      <div class="main-content">
        <div class="sidebar" id="sidebar" style="${onSettings ? "display:none" : ""}"></div>
        <div class="chat-panel" style="${onSettings ? "display:none" : ""}">
          <div class="chat-header" id="chat-header"></div>
          <div class="messages-area" id="messages-area"></div>
          ${
            onConsole
              ? ""
              : `<div class="autocomplete-popup" id="autocomplete-popup" hidden></div>
          <div class="input-area" id="input-area"></div>
          <button class="scroll-to-bottom" id="scroll-to-bottom-btn" hidden title="Scroll to bottom">
            <ha-icon icon="mdi:chevron-down"></ha-icon>
          </button>`
          }
        </div>
        <div class="settings-panel" id="panel-settings" style="${onSettings ? "" : "display:none"}"></div>
      </div>
      ${onConsole ? `<div class="input-area" id="input-area"></div>` : ""}
    </ha-card>`;

    this._wireTopBar();

    this._renderSidebar();
    if (!onSettings) {
      this._renderHeader();
      this._renderMessages();
      this._renderInput();
      if (!onConsole) this._wireScrollToBottom();
    } else {
      this._renderSettingsPanel();
    }
  }

  // Pane switcher. The sidebar panel overrides both methods with an app bar.
  _renderTopBar(unread) {
    return tabs(
      [
        { id: "chats", label: "Chat", badge: unread },
        { id: "nodes", label: "Nodes", badge: this._discoveredNodes.length },
        { id: "console", label: "Console" },
        { id: "settings", label: "Settings" },
      ],
      this._pane,
      "top-tabs",
    );
  }

  _wireTopBar() {
    onTab(this.shadowRoot, (pane) => {
      if (pane !== this._pane) this._setPane(pane);
    });
  }

  _wireScrollToBottom() {
    const area = this.shadowRoot.getElementById("messages-area");
    const btn = this.shadowRoot.getElementById("scroll-to-bottom-btn");
    if (!area || !btn) return;
    const update = () => {
      const dist = area.scrollHeight - area.scrollTop - area.clientHeight;
      btn.hidden = dist <= 80;
    };
    area.addEventListener("scroll", update, { passive: true });
    btn.addEventListener("click", () => {
      area.scrollTo({ top: area.scrollHeight, behavior: "smooth" });
    });
  }

  // Full sidebar render: rebuilds header/tabs (search input rebuilt here too —
  // called only on pane/filter/add-form toggles, NOT on every keystroke).
  _renderSidebar() {
    const el = this.shadowRoot.getElementById("sidebar");
    if (!el) return;

    const totalUnread = Object.values(this._unread).reduce((a, b) => a + b, 0);
    const onChats = this._pane === "chats";

    const chip = (label, attrs, active) =>
      button(label, `class="filter-tab" ${attrs} aria-pressed="${active}"`, {
        kind: active ? "normal" : "plain",
        size: "xs",
      });
    let filterTabs = "";
    let addForm = "";
    if (onChats) {
      filterTabs = `
        <div class="filter-tabs">
          ${chip(`All`, `data-filter="all"`, this._filter === "all")}
          ${chip(`Unread${totalUnread ? ` (${totalUnread})` : ""}`, `data-filter="unread"`, this._filter === "unread")}
          ${chip(`# Ch`, `data-filter="channels"`, this._filter === "channels")}
          ${chip(`DMs`, `data-filter="dms"`, this._filter === "dms")}
        </div>`;
      if (this._showAddChannel) {
        addForm = `
          <div class="add-form">
            <div class="add-form-row">
              ${field('class="idx"', { type: "number", min: 0, max: 255, label: "Index" })}
              ${field('class="name"', { label: "Name", placeholder: "#channel-name" })}
            </div>
            ${field('class="key"', { label: "Key (private channels, optional)" })}
            <div class="add-form-row end">
              ${button("Cancel", 'data-action="cancel-add"', { kind: "plain" })}
              ${button("Set channel", 'data-action="commit-add"', { kind: "primary" })}
            </div>
            <div class="hint"><code>#name</code> is a community channel anyone can join by name. Any other name is private: paste its 32-character key to join, or leave the key empty to create one.</div>
          </div>`;
      }
    } else if (this._pane === "nodes") {
      filterTabs = `
        <div class="filter-tabs">
          ${chip(`All`, `data-node-filter="all"`, this._nodeFilter === "all")}
          ${chip(`Clients`, `data-node-filter="clients"`, this._nodeFilter === "clients")}
          ${chip(`Repeaters`, `data-node-filter="repeaters"`, this._nodeFilter === "repeaters")}
        </div>`;
    } else if (this._pane === "console") {
      const CMDS = [
        { sig: "send_advert [true]", desc: "Zero-hop advert, true floods it" },
        { sig: "send_appstart", desc: "Show the companion's settings" },
        { sig: "send_device_query", desc: "Show firmware and hardware" },
        { sig: "get_bat", desc: "Get battery level" },
        { sig: "get_time", desc: "Get device time" },
        { sig: "get_stats_core", desc: "Battery, uptime and queue" },
        { sig: "get_stats_radio", desc: "Noise floor, RSSI, SNR, airtime" },
        { sig: "get_stats_packets", desc: "Packet counters" },
        { sig: "get_channel <idx>", desc: "Show a channel, with its key" },
        { sig: "set_channel <idx> <name> <key>", desc: "Set channel" },
        { sig: "set_name <name>", desc: "Set node name" },
        {
          sig: "set_radio <freq> <bw> <sf> <cr> [repeat]",
          desc: "Set radio parameters",
        },
        { sig: "set_tx_power <dbm>", desc: "Set TX power" },
        { sig: "set_coords <lat> <lon>", desc: "Set GPS coordinates" },
        { sig: "set_path_hash_mode <0|1|2>", desc: "Set path hash mode" },
        {
          sig: 'run_cli_command "<command>"',
          desc: "Firmware CLI, e.g. get radio.rxgain (fw ≥ 1.18)",
        },
        { sig: "reset_path <contact>", desc: "Reset path to contact" },
        { sig: "send_msg <contact> <text>", desc: "Send direct message" },
        {
          sig: "send_login_sync <contact> <password>",
          desc: "Log in to a repeater or room",
        },
        { sig: "send_cmd <contact> <command>", desc: "Command a repeater" },
        { sig: "req_status_sync <contact>", desc: "Request repeater status" },
      ];
      filterTabs = commandList(
        `Available Commands${this._isAdmin ? "" : " (administrators only)"}`,
        CMDS,
      );
    }

    const addBtn = onChats
      ? iconButton("mdi:plus", "Add # channel", 'data-action="toggle-add"')
      : "";
    const advertBtn = iconButton(
      "mdi:access-point",
      "Send advert (announce yourself to the mesh)",
      'class="advert-btn" data-action="open-advert"',
    );

    el.innerHTML = `
      <div class="sidebar-header"${this._pane === "console" ? ' style="display:none"' : ""}>
        ${field('class="search-input"', {
          type: "search",
          label: onChats ? "Search chats" : "Search nodes",
          value: this._search,
        })}
        <div id="header-actions">${addBtn}${advertBtn}</div>
      </div>
      ${filterTabs}
      ${addForm}
      ${this._pane !== "console" ? `<div class="channel-list" id="channel-list"></div>` : ""}`;

    hydrate(el, this._hass);
    const searchInput = el.querySelector(".search-input");
    if (searchInput) {
      searchInput.addEventListener("input", (e) => {
        this._search = e.target.value;
        // Partial render — keeps focus & caret position in the input.
        this._renderSidebarList();
      });
    }

    el.querySelectorAll(".filter-tab[data-filter]").forEach((b) =>
      b.addEventListener("click", () => {
        this._filter = b.dataset.filter;
        this._saveViewState();
        this._renderSidebar();
      }),
    );
    el.querySelectorAll(".filter-tab[data-node-filter]").forEach((b) =>
      b.addEventListener("click", () => {
        this._nodeFilter = b.dataset.nodeFilter;
        this._saveViewState();
        this._renderSidebar();
      }),
    );

    const addBtnEl = el.querySelector('[data-action="toggle-add"]');
    if (addBtnEl)
      addBtnEl.addEventListener("click", () => {
        this._showAddChannel = !this._showAddChannel;
        this._renderSidebar();
      });
    const cancelBtn = el.querySelector('[data-action="cancel-add"]');
    if (cancelBtn)
      cancelBtn.addEventListener("click", () => {
        this._showAddChannel = false;
        this._renderSidebar();
      });
    const commitBtn = el.querySelector('[data-action="commit-add"]');
    if (commitBtn)
      commitBtn.addEventListener("click", () => {
        const idxEl = el.querySelector(".add-form .idx");
        const nameEl = el.querySelector(".add-form .name");
        const idx = parseInt(idxEl?.value, 10);
        const name = nameEl?.value || "";
        const key = el.querySelector(".add-form .key")?.value || "";
        this._addChannel(idx, name, key);
      });

    const advertBtnEl = el.querySelector('[data-action="open-advert"]');
    if (advertBtnEl)
      advertBtnEl.addEventListener("click", (e) => {
        e.stopPropagation();
        this._toggleAdvertMenu();
      });

    onCommandPick(el, (text) => {
      const input = this.shadowRoot.querySelector(".console-input");
      if (input) {
        input.value = text;
        input.focus();
      }
      this.classList.add("mobile-show-chat");
    });

    this._renderSidebarList();
  }

  // Partial render of just the list — preserves the search input & its focus.
  _renderSidebarList() {
    const list = this.shadowRoot.getElementById("channel-list");
    if (!list) return;

    if (this._pane === "chats") {
      const keys = this._filteredChatKeys();
      const hiddenCount = this._hiddenChats.size;
      const footer = hiddenCount
        ? `<div class="hidden-footer" data-action="unhide-all"
                title="Restore all closed chats">+ Show ${hiddenCount} hidden chat${hiddenCount === 1 ? "" : "s"}</div>`
        : "";
      if (!keys.length) {
        list.innerHTML = `<div class="empty-list">${hiddenCount ? "All chats are hidden." : "No chats yet."}<br>Send a message or tap <b>+</b> to add a # channel.</div>${footer}`;
        const unh = list.querySelector('[data-action="unhide-all"]');
        if (unh) unh.addEventListener("click", () => this._unhideAll());
        return;
      }
      list.innerHTML =
        keys.map((key) => this._renderChatRow(key)).join("") + footer;
      list.querySelectorAll(".channel-item").forEach((item) => {
        item.addEventListener("click", (e) => {
          if (e.target.closest('[data-action="close-chat"]')) return;
          this._selectKey(item.dataset.key);
        });
      });
      list.querySelectorAll('[data-action="close-chat"]').forEach((btn) => {
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          this._hideChat(btn.dataset.key);
        });
      });
      const unh = list.querySelector('[data-action="unhide-all"]');
      if (unh) unh.addEventListener("click", () => this._unhideAll());
    } else if (this._pane === "nodes") {
      const nodes = this._filteredNodes();
      if (!nodes.length) {
        list.innerHTML = `<div class="empty-list">No nodes discovered yet.</div>`;
        return;
      }
      list.innerHTML = nodes.map((n) => this._renderNodeRow(n)).join("");
      list
        .querySelectorAll(".channel-item")
        .forEach((item) =>
          item.addEventListener("click", () =>
            this._selectKey(item.dataset.key),
          ),
        );
    } else {
      // console pane — sidebar list is empty
      list.innerHTML = `<div class="empty-list" style="font-size:11px;opacity:0.7">Send MeshCore commands<br>and see feedback in the panel.</div>`;
    }
  }

  _renderChatRow(key) {
    const name = this._channelName(key);
    const color = colorForName(key);
    const icon = this._channelIcon(key);
    const active = key === this._activeKey;
    const unread = this._unread[key] || 0;
    const msgs = this._messages[key] || [];
    const last = msgs[msgs.length - 1];
    const sub = last
      ? `${esc(last.sender)}: ${esc((last.text || "").substring(0, 30))}${(last.text || "").length > 30 ? "…" : ""}`
      : "No messages";
    return `
      <div class="channel-item ${active ? "active" : ""}" data-key="${esc(key)}">
        <div class="channel-icon" style="${iconStyle(color)}">${esc(icon)}</div>
        <div class="channel-info">
          <div class="channel-name">
            ${esc(name)}
            ${key.startsWith("ch:") && this._channelScopes[key] ? `<span class="scope-badge">${esc(this._channelScopes[key])}</span>` : ""}
          </div>
          <div class="channel-sub">${sub}</div>
        </div>
        ${unread ? `<div class="unread-badge">${unread}</div>` : ""}
        <button class="chat-close" data-action="close-chat" data-key="${esc(key)}" title="Close chat (hide from sidebar)">×</button>
      </div>`;
  }

  _renderNodeRow(node) {
    const key = `node:${node.pubkey_prefix}`;
    const color = colorForName(node.name);
    const icon = (node.name[0] || "?").toUpperCase();
    const active = key === this._activeKey;
    const sub = `${node.type}${node.added_to_node === false ? " · discovered" : ""}`;
    return `
      <div class="channel-item ${active ? "active" : ""}" data-key="${esc(key)}">
        <div class="channel-icon" style="${iconStyle(color)}">
          ${esc(icon)}
          <div class="presence-dot ${node.online ? "online" : ""}"></div>
        </div>
        <div class="channel-info">
          <div class="channel-name">${esc(node.name)}</div>
          <div class="channel-sub node-type">${esc(sub)}</div>
        </div>
      </div>`;
  }

  _renderHeader() {
    const el = this.shadowRoot.getElementById("chat-header");
    if (!el) return;
    if (this._pane === "console") {
      const count = this._consoleLogs.length;
      el.innerHTML = `
        ${iconButton("mdi:arrow-left", "Back", 'class="mobile-back" data-action="mobile-back"')}
        <div class="chat-header-icon" style="background:#1e293b33;color:#94a3b8;border:1.5px solid #94a3b844;font-family:monospace">&gt;_</div>
        <div class="chat-header-info">
          <div class="chat-header-name">Console</div>
          <div class="chat-header-sub">${count} command${count === 1 ? "" : "s"}</div>
        </div>
        ${iconButton("mdi:delete-sweep", "Clear log", 'data-action="clear-console"')}
        <div class="status-dot" title="Connected"></div>`;
      el.querySelector('[data-action="mobile-back"]')?.addEventListener(
        "click",
        () => this._goBack(),
      );
      el.querySelector('[data-action="clear-console"]')?.addEventListener(
        "click",
        () => {
          this._consoleLogs = [];
          this._saveConsoleHistory();
          this._renderHeader();
          this._renderMessages();
        },
      );
      return;
    }
    if (!this._activeKey) {
      el.innerHTML = `<div class="chat-header-name" style="color:var(--text3)">Select a chat or node</div>`;
      return;
    }
    const key = this._activeKey;
    const name = this._channelName(key);
    const color = colorForName(key);
    const icon = this._channelIcon(key);

    let sub = "";
    if (key.startsWith("ch:") || key.startsWith("dm:")) {
      const msgs = this._messages[key] || [];
      sub = `${msgs.length} message${msgs.length === 1 ? "" : "s"}`;
    } else if (key.startsWith("node:")) {
      const pk = key.split(":")[1];
      const node = this._discoveredNodes.find((n) => n.pubkey_prefix === pk);
      sub = node ? `${node.type} · ${node.online ? "online" : "offline"}` : "";
    }

    // Show the hops-toggle only on chat keys (it has no meaning on node detail).
    const isChat = key.startsWith("ch:") || key.startsWith("dm:");
    const hopsBtn = isChat
      ? iconButton(
          "mdi:transit-connection-variant",
          `${this._showHops ? "Hide" : "Show"} hops & repeater info under messages`,
          `class="hops-toggle ${this._showHops ? "on" : ""}" data-action="toggle-hops"`,
        )
      : "";

    const isChannel = key.startsWith("ch:");
    let scopeBtn = "";
    let scopePickerHtml = "";
    if (isChannel) {
      this._loadScopeStateIfNeeded();
      const selScope = this._channelScopes[key] || "";
      const open = this._scopeOpenKey === key;
      scopeBtn = button(
        `${selScope || "global"} ${open ? "▴" : "▾"}`,
        `data-action="scope-toggle" aria-expanded="${open}" title="Scope of the messages you send here"`,
        { kind: selScope ? "normal" : "plain" },
      );
      scopePickerHtml = `
        <div class="scope-row"${open ? "" : " hidden"}>
          ${field('class="scope-select" data-action="scope-select"', {
            type: "select",
            label: "Scope",
            // An empty value would show as "nothing selected".
            options: [["*", "global"], ...this._availableScopes],
            value: selScope || "*",
          })}
          ${iconButton("mdi:plus", "Add scope", 'data-action="scope-add"')}
          ${field('class="scope-new-input" data-action="scope-new-input" hidden', { label: "New scope", placeholder: "#region" })}
          ${iconButton("mdi:check", "Confirm", 'data-action="scope-new-confirm" hidden')}
        </div>`;
    }

    el.innerHTML = `
      ${iconButton("mdi:arrow-left", "Back to chats", 'class="mobile-back" data-action="mobile-back"')}
      <div class="chat-header-icon" style="${iconStyle(color)}">${esc(icon)}</div>
      <div class="chat-header-info">
        <div class="chat-header-name">${esc(name)}</div>
        <div class="chat-header-sub">${esc(sub)}</div>
      </div>
      ${scopeBtn}
      ${hopsBtn}
      <div class="status-dot" title="Connected"></div>
      ${scopePickerHtml}`;

    hydrate(el, this._hass);
    const backBtn = el.querySelector('[data-action="mobile-back"]');
    if (backBtn)
      backBtn.addEventListener("click", () => this._goBack());
    const hopsBtnEl = el.querySelector('[data-action="toggle-hops"]');
    if (hopsBtnEl)
      hopsBtnEl.addEventListener("click", () => this._toggleHops());

    // Scope picker wiring (channel views only)
    el.querySelector('[data-action="scope-toggle"]')?.addEventListener(
      "click",
      () => {
        this._scopeOpenKey = this._scopeOpenKey === key ? null : key;
        this._renderHeader();
      },
    );
    const scopeSel = el.querySelector('[data-action="scope-select"]');
    if (scopeSel) {
      scopeSel.addEventListener("change", () => {
        const v = scopeSel.value;
        if (v && v !== "*") this._channelScopes[key] = v;
        else delete this._channelScopes[key];
        this._saveScopeState();
        this._scopeOpenKey = null;
        this._renderHeader();
        this._renderSidebarList();
      });
    }
    const scopeAddBtn = el.querySelector('[data-action="scope-add"]');
    const scopeInput = el.querySelector('[data-action="scope-new-input"]');
    const scopeConfirm = el.querySelector('[data-action="scope-new-confirm"]');
    const _showScopeInput = (show) => {
      if (scopeInput) scopeInput.hidden = !show;
      if (scopeConfirm) scopeConfirm.hidden = !show;
      if (scopeAddBtn) scopeAddBtn.hidden = show;
      if (show && scopeInput) scopeInput.focus();
    };
    const _confirmNewScope = () => {
      let v = scopeInput?.value?.trim() ?? "";
      if (!v) {
        _showScopeInput(false);
        return;
      }
      if (!v.startsWith("#")) v = "#" + v;
      this._addAvailableScope(v);
      this._channelScopes[key] = v;
      this._saveScopeState();
      this._scopeOpenKey = null;
      this._renderHeader();
      this._renderSidebarList();
    };
    if (scopeAddBtn)
      scopeAddBtn.addEventListener("click", () => _showScopeInput(true));
    if (scopeConfirm) scopeConfirm.addEventListener("click", _confirmNewScope);
    if (scopeInput) {
      scopeInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          _confirmNewScope();
        }
        if (e.key === "Escape") _showScopeInput(false);
      });
    }
  }

  _toggleHops() {
    this._showHops = !this._showHops;
    this._settings = this._settings || {};
    this._settings.show_hops = this._showHops;
    this._saveSettings();
    this._applyHopsVisibility();
    this._renderHeader();
  }

  _applyHopsVisibility() {
    if (this._showHops) this.classList.remove("hide-hops");
    else this.classList.add("hide-hops");
  }

  async _injectNodeHaMap(node) {
    if (!customElements.get("ha-map")) {
      try {
        const helpers = await window.loadCardHelpers();
        await helpers.createCardElement({ type: "map", entities: [] });
        await Promise.race([
          customElements.whenDefined("ha-map"),
          new Promise((_, rej) => setTimeout(rej, 10000)),
        ]);
      } catch {
        const s = this.shadowRoot.getElementById("node-ha-map-slot");
        if (s) s.textContent = "Map unavailable";
        return;
      }
    }
    const slot = this.shadowRoot.getElementById("node-ha-map-slot");
    if (!slot) return;
    const a = node.attrs || {};
    const lat = parseFloat(a.adv_lat);
    const lon = parseFloat(a.adv_lon);
    if (isNaN(lat) || isNaN(lon)) return;
    const haMap = document.createElement("ha-map");
    haMap.hass = this._hass;
    haMap.entities = node.entity_id ? [{ entity_id: node.entity_id }] : [];
    haMap.centerLatLng = [lat, lon];
    haMap.zoom = 13;
    slot.innerHTML = "";
    slot.appendChild(haMap);
  }

  // ── Trace ─────────────────────────────────────────────────────────
  async _traceNode(pk) {
    if (this._traces[pk]?.busy) return;
    this._traces[pk] = { busy: true };
    this._renderMessages();
    const reasons = {
      not_connected: "the companion is not connected",
      contact_not_found: "the contact was not found",
      contact_not_on_device: "the contact is not saved on the device",
      path_discovery_timeout: "no route to the node was found",
      path_discovery_failed: "the route discovery failed",
      path_discovery_rejected: "the device refused the route discovery",
      timeout: "the node did not answer in time",
    };
    try {
      const resp = await this._callWithResponse("trace", {
        pubkey_prefix: pk.toLowerCase(),
      });
      this._traces[pk] = resp?.trace
        ? { trace: resp.trace }
        : { error: reasons[resp?.error] || resp?.error || "no response" };
    } catch (err) {
      this._traces[pk] = { error: err?.message || String(err) };
    }
    if (this._activeKey === `node:${pk}` && this._pane === "nodes")
      this._renderMessages();
  }

  // Name for a hop hash (a public-key prefix). Short hashes can match several
  // nodes; then only the hash is certain.
  _hopName(hash) {
    const h = String(hash).toLowerCase();
    const hits = this._discoveredNodes.filter((n) =>
      n.pubkey_prefix.toLowerCase().startsWith(h),
    );
    if (hits.length === 1) return `${hits[0].name} (${h})`;
    return hits.length ? `${h} (${hits.length} possible nodes)` : h;
  }

  _renderTrace(node) {
    // Only contacts saved on the companion can be traced.
    if (!node.added_to_node) return "";
    const t = this._traces[node.pubkey_prefix] || {};
    let result = "";
    if (t.busy)
      result = `<div class="help">Waiting for the reply. This can take up to 90 seconds when the route is unknown.</div>`;
    else if (t.error)
      result = `<div class="trace-error">Trace failed: ${esc(t.error)}</div>`;
    else if (t.trace) {
      const hops = (t.trace.path || [])
        .map((h) => {
          const snr =
            typeof h.snr === "number" ? `${h.snr.toFixed(1)} dB` : "—";
          return `<li><span>${esc(h.hash ? this._hopName(h.hash) : "This companion")}</span><span class="trace-snr">${snr}</span></li>`;
        })
        .join("");
      const ms = t.trace.round_trip_ms;
      result = `
        <div class="help">${esc(t.trace.hops ?? "?")} hops there and back${typeof ms === "number" ? ` · ${(ms / 1000).toFixed(1)} s round trip` : ""}</div>
        <ol class="trace-hops">${hops}</ol>`;
    }
    return `
      <div class="trace">
        ${button(t.busy ? "Tracing…" : "Trace route", 'data-action="trace"', { disabled: t.busy })}
        ${result}
      </div>`;
  }

  _renderMessages() {
    // While the browser tab is hidden the messages container has no reliable
    // layout (clientHeight/scrollHeight read as 0), so the scroll-restore math
    // below would mistake the view for "at bottom" and jump to the top. Defer
    // until the tab is visible again — not touching innerHTML here preserves the
    // current scrollTop, and the visibilitychange handler re-renders on return.
    if (document.hidden) {
      this._deferredMessageRender = true;
      return;
    }
    const el = this.shadowRoot.getElementById("messages-area");
    if (!el) return;
    this._touchOutbox();
    if (this._pane === "console") {
      this._renderConsoleLog(el);
      return;
    }
    if (!this._activeKey) {
      el.innerHTML = "";
      return;
    }
    const key = this._activeKey;

    // Node detail view
    if (key.startsWith("node:")) {
      const pk = key.split(":")[1];
      const node = this._discoveredNodes.find((n) => n.pubkey_prefix === pk);
      if (!node) {
        el.innerHTML = "";
        return;
      }
      const a = node.attrs || {};
      const lastAdv = a.last_advert
        ? new Date((a.last_advert || 0) * 1000).toLocaleString()
        : "—";
      const rows = [
        ["Name", node.name],
        ["Type", node.type],
        ["Status", node.online ? "online" : "offline"],
        ["Public key", a.public_key || node.pubkey_prefix],
        ["Last advert", lastAdv],
        a.adv_lat ? ["Latitude", a.adv_lat] : null,
        a.adv_lon ? ["Longitude", a.adv_lon] : null,
        [
          "On device",
          a.added_to_node === false ? "no (discovered only)" : "yes",
        ],
      ].filter(Boolean);
      const hasGps = !!(a.adv_lat && a.adv_lon);
      const traceHtml = this._renderTrace(node);
      el.innerHTML = `
        <div class="node-detail">
          <h3>${esc(node.name)}</h3>
          ${hasGps ? `<div class="node-map-wrap"><div class="node-map-title">Location</div><div id="node-ha-map-slot" class="node-map-container"></div></div>` : ""}
          ${rows
            .map(
              ([k, v]) =>
                `<div class="kv"><div class="k">${esc(k)}</div><div class="v">${esc(String(v))}</div></div>`,
            )
            .join("")}
          ${traceHtml}
        </div>`;
      el.querySelector('[data-action="trace"]')?.addEventListener("click", () =>
        this._traceNode(node.pubkey_prefix),
      );
      if (hasGps) this._injectNodeHaMap(node);
      return;
    }

    // Chat view
    const msgs = this._messages[key] || [];
    if (!msgs.length) {
      el.innerHTML = `
        <div class="empty-state">
          <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
            <path d="M21 15a2 2 0 01-2 2H7l-4 4V5a2 2 0 012-2h14a2 2 0 012 2z"/>
          </svg>
          <p>No messages yet</p>
        </div>`;
      return;
    }

    const groups = [];
    msgs.forEach((msg, i) => {
      const prev = msgs[i - 1];
      if (
        prev &&
        prev.sender === msg.sender &&
        prev.own === msg.own &&
        msg.ts - prev.ts < 120000
      ) {
        groups[groups.length - 1].messages.push(msg);
      } else {
        groups.push({ sender: msg.sender, own: msg.own, messages: [msg] });
      }
    });

    // Capture scroll state before replacing innerHTML (which resets scrollTop to 0).
    // distFromBottom lets us restore position when content is prepended (e.g. history load).
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const shouldScrollToBottom =
      this._pendingScrollToBottom || distFromBottom <= 40;

    const replyIconSvg = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 17 4 12 9 7"/><path d="M20 18v-2a4 4 0 0 0-4-4H4"/></svg>`;

    const myName = this._myName;

    el.innerHTML = groups
      .map((group) => {
        const color = colorForName(group.sender);
        return `
        <div class="msg-group">
          ${!group.own ? `<div class="msg-sender" style="color:${color}">${esc(group.sender)}</div>` : ""}
          ${group.messages
            .map((msg) => {
              const parsed = this._parseMention(msg.text || "");
              const idx = msgs.indexOf(msg);
              const mentionsMe =
                !!myName &&
                (parsed.mention?.name === myName ||
                  (/\@\[([^\]]{1,64})\]/g.test(parsed.body) &&
                    this._mentionsName(parsed.body, myName)));
              const mentionChip = parsed.mention
                ? `<span class="mention-chip ${parsed.mention.name === myName ? "me" : ""}" data-mention="${esc(parsed.mention.name)}">@${esc(parsed.mention.name)}</span> `
                : "";
              const bodyHtml = this._renderInlineMentions(parsed.body, myName);
              const metaHtml = this._renderMessageMeta(msg);
              const ack = group.own ? this._ackLevel(msg) : "";
              const resendBtn =
                group.own && this._needsResend(msg)
                  ? `<button class="resend-btn" data-resend-idx="${idx}">↺ Resend</button>`
                  : "";
              const copyIconSvg = `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`;
              return `<div class="msg-row ${group.own ? "own" : ""} ${mentionsMe ? "mentions-me" : ""}" data-msg-idx="${idx}"><div class="msg-bubble"${ack ? ` data-ack="${ack}"` : ""}><span class="msg-text">${mentionChip}${bodyHtml}</span>${metaHtml}${resendBtn}</div><button class="reply-action" data-reply-idx="${idx}" title="Reply">${replyIconSvg}</button><button class="copy-action" data-copy-idx="${idx}" title="Copy message">${copyIconSvg}</button><span class="msg-time" title="${esc(formatTime(msg.ts))}">${relativeTime(msg.ts)}</span></div>`;
            })
            .join("")}
        </div>`;
      })
      .join("");

    // Wire reply buttons
    el.querySelectorAll(".reply-action").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const i = parseInt(btn.dataset.replyIdx, 10);
        const target = msgs[i];
        if (target)
          this._setReply(key, {
            sender: target.sender,
            // Use the BODY (after stripping any leading mention) so the reply
            // bar shows the actual content the user is replying to.
            text: this._parseMention(target.text || "").body,
            ts: target.ts,
          });
      });
    });

    // Copy message text to clipboard.
    el.querySelectorAll(".copy-action").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const i = parseInt(btn.dataset.copyIdx, 10);
        const target = msgs[i];
        if (target?.text)
          navigator.clipboard.writeText(target.text).catch(() => {});
      });
    });

    // Click a leading mention chip → reply to that user.
    el.querySelectorAll(".mention-chip").forEach((m) => {
      m.addEventListener("click", (e) => {
        e.stopPropagation();
        const name = m.dataset.mention;
        if (name)
          this._setReply(key, { sender: name, text: "", ts: Date.now() });
      });
    });

    // Click a #channel chip → navigate to that channel.
    el.querySelectorAll(".channel-chip").forEach((chip) => {
      chip.addEventListener("click", (e) => {
        e.stopPropagation();
        const idxStr = chip.dataset.channelIdx;
        const tag = chip.dataset.channelTag;
        let targetKey = null;
        if (idxStr !== "") {
          targetKey = `ch:${idxStr}`;
        } else {
          // Try matching by name in case index wasn't resolved at render time.
          const ch = this._discoveredChannels.find(
            (c) =>
              c.name &&
              c.name.replace(/^#/, "").toLowerCase() ===
                (tag || "").toLowerCase(),
          );
          if (ch != null) targetKey = `ch:${ch.idx}`;
        }
        if (targetKey && this._chatKeys().includes(targetKey)) {
          this._selectKey(targetKey);
        }
      });
    });

    // Resend button on unacknowledged own messages.
    el.querySelectorAll(".resend-btn").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const i = parseInt(btn.dataset.resendIdx, 10);
        const target = msgs[i];
        if (target) this._resendMessage(key, target);
      });
    });

    if (shouldScrollToBottom) {
      el.scrollTop = el.scrollHeight;
      this._pendingScrollToBottom = false;
    } else {
      // Restore position relative to the bottom so prepended history (older
      // messages inserted above) doesn't teleport the view to the top.
      el.scrollTop = el.scrollHeight - el.clientHeight - distFromBottom;
    }
  }

  // Returns "confirmed" when delivery is confirmed (repeater heard / DM ACK'd), "" otherwise.
  // Used by data-ack for the compact tick and by _needsResend.
  _ackLevel(msg) {
    const m = msg.meta;
    if (!m || m.send_error) return "";
    if (m.message_type === "direct")
      return m.ack_received === true ? "confirmed" : "";
    if (m.message_type === "channel") {
      const heard =
        m.repeater_count > 0 ||
        (Array.isArray(m.rx_log_data) && m.rx_log_data.length > 0) ||
        (m.ls?.state === "seen" && m.ls.obs > 0 && !this._litescopeFellShort(m));
      return heard ? "confirmed" : "";
    }
    return "";
  }

  // Long channel messages don't fit the companion's serial frame, so their
  // relayed copies can't be heard: zero repeats then means "unknown".
  _repeatsUnknown(m) {
    return m.message_type === "channel" && m.repeats_observable === false;
  }

  _needsResend(msg) {
    const m = msg.meta;
    if (!m || !m.outgoing || m.send_error || m.progressive) return false;
    if (this._repeatsUnknown(m)) return false;
    // An automatic resend already replaced this message.
    if (m.ls?.resent) return false;
    return this._ackLevel(msg) !== "confirmed";
  }

  _renderMessageMeta(msg) {
    const m = msg.meta;
    if (!m) return "";

    // Surface send errors inline under the bubble.
    if (m.send_error) {
      return `<div class="msg-meta" style="color:#f87171"><span class="meta-icon">✕</span> ${esc(m.send_error)}</div>`;
    }

    let icon = "",
      text = "",
      repeaters = null,
      scope = null;

    if (m.outgoing) {
      if (m.message_type === "direct") {
        if (m.ack_received === true) {
          icon = "✓";
          text = "delivered";
        } else if (m.ack_received === false) {
          icon = "✕";
          text = "no ACK";
        } else {
          icon = "↑";
          text = "sent";
        }
      } else if (m.message_type === "channel") {
        const list = this._repeatersFromRxLog(m.rx_log_data);
        const n = m.repeater_count != null ? m.repeater_count : list.length;
        if (m.auto_resend) scope = `auto-resend ${m.auto_resend}`;
        if (n > 0) {
          icon = "📡";
          text = `heard by ${n} repeater${n === 1 ? "" : "s"}`;
          repeaters = list;
        } else if (m.progressive) {
          icon = "📡";
          text = "sending…";
        } else if (this._repeatsUnknown(m)) {
          icon = "📡";
          text = "unconfirmed (too long to hear repeats)";
        } else {
          icon = "📡";
          text = "broadcast (no relays heard)";
        }
      }
    } else {
      // Incoming
      if (m.message_type === "direct") {
        const h = m.hop_count;
        if (h === 0) {
          icon = "↘";
          text = "direct";
        } else if (typeof h === "number" && h > 0) {
          icon = "↘";
          text = `${h} hop${h === 1 ? "" : "s"}`;
        }
        if (typeof m.snr === "number") {
          text = (text ? `${text} · ` : "") + `SNR ${m.snr.toFixed(1)} dB`;
        }
      } else if (m.message_type === "channel") {
        const list = this._repeatersFromRxLog(m.rx_log_data);
        if (list.length) {
          // list now contains ALL unique hops in the path (full trace).
          icon = "↘";
          text = `${list.length} hop${list.length === 1 ? "" : "s"}`;
          repeaters = list;
        }
        scope = Array.isArray(m.rx_log_data)
          ? (m.rx_log_data.find((e) => e?.flood_scope)?.flood_scope ?? null)
          : null;
        if (scope && !text) {
          icon = "↘";
          text = "received";
        }
      }
    }

    if (!text) return "";

    const MAX_VISIBLE = this._settings?.max_repeaters ?? 4;
    const repeaterChips = (() => {
      if (!repeaters || !repeaters.length) return "";
      const visible = repeaters.slice(0, MAX_VISIBLE);
      const overflow = repeaters.slice(MAX_VISIBLE);
      const chips = visible
        .map(
          (r) =>
            `<span class="meta-rp" title="${esc(r.full || r.byte)}">${esc(r.name)}</span>`,
        )
        .join("");
      const moreChip = overflow.length
        ? `<span class="meta-rp more">+${overflow.length}<span class="meta-rp-overflow">${overflow
            .map(
              (r) =>
                `<span class="meta-rp-overflow-item" title="${esc(r.full || r.byte)}">${esc(r.name)}</span>`,
            )
            .join("")}</span></span>`
        : "";
      return ` <span class="meta-rps">${chips}${moreChip}</span>`;
    })();
    const scopeChip = scope
      ? ` <span class="meta-scope">${esc(scope)}</span>`
      : "";
    const lsChip = m.outgoing ? this._renderLitescopeChip(m) : "";
    return `<div class="msg-meta"><span class="meta-icon">${icon}</span> ${esc(text)}${repeaterChips}${scopeChip}${lsChip}</div>`;
  }

  // Walk ALL path nodes from ALL rx_log_data entries — deduplicated, ordered by first appearance.
  _repeatersFromRxLog(rxLogData) {
    if (!Array.isArray(rxLogData) || !rxLogData.length) return [];
    const out = new Map(); // hex -> {name, byte, full}
    for (const entry of rxLogData) {
      if (!entry) continue;
      const size = entry.path_hash_size || 1;
      const stride = size * 2; // hex chars per node in path string
      // Prefer the pre-split path_nodes array; fall back to splitting path string.
      let nodes;
      if (Array.isArray(entry.path_nodes) && entry.path_nodes.length) {
        nodes = entry.path_nodes;
      } else if (
        typeof entry.path === "string" &&
        entry.path.length >= stride
      ) {
        nodes = [];
        for (let i = 0; i + stride <= entry.path.length; i += stride)
          nodes.push(entry.path.slice(i, i + stride));
      } else {
        continue;
      }
      for (const nodeHex of nodes) {
        if (!nodeHex) continue;
        const k = nodeHex.toLowerCase();
        if (out.has(k)) continue;
        const match = this._discoveredNodes.find(
          (n) => n.pubkey_prefix && n.pubkey_prefix.toLowerCase().startsWith(k),
        );
        const fullPk = match?.pubkey_prefix || "";
        const name = match?.name || `…${k}`;
        out.set(k, { name, byte: k, full: fullPk });
      }
    }
    return Array.from(out.values());
  }

  _mentionsName(body, name) {
    if (!body || !name) return false;
    const re = /@\[([^\]]{1,64})\]/g;
    let m;
    while ((m = re.exec(body)) !== null) {
      if (m[1].trim() === name) return true;
    }
    return false;
  }

  _renderInlineMentions(body, myName) {
    if (!body) return "";
    // Split on @[name] mentions AND #word channel references.
    const parts = String(body).split(/(@\[[^\]]{1,64}\]|#[\w\-]+)/g);
    return parts
      .map((p) => {
        // @[NAME] mention
        const mention = p.match(/^@\[([^\]]{1,64})\]$/);
        if (mention) {
          const name = mention[1].trim();
          const cls =
            myName && name === myName
              ? "mention-chip inline me"
              : "mention-chip inline";
          return `<span class="${cls}" data-mention="${esc(name)}">@${esc(name)}</span>`;
        }
        // #channel reference
        const chanRef = p.match(/^#([\w\-]+)$/);
        if (chanRef) {
          const tag = chanRef[1];
          // Find a matching channel by name (strip leading # for comparison).
          const ch = this._discoveredChannels.find(
            (c) =>
              c.name &&
              c.name.replace(/^#/, "").toLowerCase() === tag.toLowerCase(),
          );
          const chIdx = ch?.idx ?? null;
          return `<span class="channel-chip" data-channel-idx="${chIdx ?? ""}" data-channel-tag="${esc(tag)}">#${esc(tag)}</span>`;
        }
        return esc(p);
      })
      .join("");
  }

  _renderInput() {
    const el = this.shadowRoot.getElementById("input-area");
    if (!el) return;
    if (this._pane === "console") {
      this._renderConsoleInput(el);
      return;
    }
    if (!this._activeKey || this._activeKey.startsWith("node:")) {
      el.innerHTML = "";
      el.style.display = "none";
      const rb = this.shadowRoot.getElementById("reply-bar");
      if (rb) rb.remove();
      this._dismissAutocomplete();
      return;
    }
    el.style.display = "";

    // Preserve draft text across re-renders (e.g. when reply is set while typing).
    const prevInput = el.querySelector(".msg-input");
    const savedText = prevInput ? prevInput.value : "";
    const savedCursor = prevInput ? prevInput.selectionStart : null;

    const reply = this._replyDrafts[this._activeKey];

    // Replace any existing reply-bar before rebuilding.
    const existingRb = this.shadowRoot.getElementById("reply-bar");
    if (existingRb) existingRb.remove();

    el.innerHTML = `<div class="byte-counter"></div><textarea class="msg-input" placeholder="${reply ? `Mention @${esc(reply.sender || "user")}…` : "Type a message…"}" rows="1" data-bwignore></textarea>${iconButton("mdi:send", "Send", 'class="send-btn"')}`;

    if (reply) {
      el.insertAdjacentHTML(
        "beforebegin",
        `<div class="reply-bar" id="reply-bar"><div class="reply-bar-inner"><span class="reply-bar-icon"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 17 4 12 9 7"/><path d="M20 18v-2a4 4 0 0 0-4-4H4"/></svg></span><div class="reply-bar-text"><span class="who">@[${esc(reply.sender || "")}]</span><span class="what">${esc(reply.text || "(no preview)")}</span></div>${iconButton("mdi:close", "Cancel reply (Esc)", 'data-action="cancel-reply"')}</div></div>`,
      );
      const cancel = this.shadowRoot.querySelector(
        '[data-action="cancel-reply"]',
      );
      if (cancel)
        cancel.addEventListener("click", () =>
          this._clearReply(this._activeKey),
        );
    }

    const input = el.querySelector(".msg-input");
    const btn = el.querySelector(".send-btn");

    // Restore any draft text that was present before the re-render.
    if (savedText) {
      input.value = savedText;
      if (savedCursor != null) {
        input.selectionStart = input.selectionEnd = savedCursor;
      }
    }

    const _autoResize = () => {
      input.style.height = "auto";
      input.style.height = Math.min(input.scrollHeight, 140) + "px";
    };
    input.addEventListener("input", () => {
      _autoResize();
      this._updateAutocomplete(input);
      this._updateByteCounter();
    });
    input.addEventListener("keydown", (e) => {
      if (this._autocomplete) {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          this._autocomplete.idx =
            (this._autocomplete.idx + 1) % this._autocomplete.items.length;
          this._renderAutocomplete();
          return;
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          this._autocomplete.idx =
            (this._autocomplete.idx - 1 + this._autocomplete.items.length) %
            this._autocomplete.items.length;
          this._renderAutocomplete();
          return;
        }
        if (e.key === "Enter" || e.key === "Tab") {
          e.preventDefault();
          this._selectAutocomplete(input);
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          this._dismissAutocomplete();
          return;
        }
      }
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        this._sendMessage();
      } else if (e.key === "Escape" && this._replyDrafts[this._activeKey]) {
        e.preventDefault();
        this._clearReply(this._activeKey);
      }
    });
    btn.addEventListener("click", () => this._sendMessage());
    this._updateByteCounter();
  }

  // ── Autocomplete ──────────────────────────────────────────────────────────

  _updateAutocomplete(inputEl) {
    const val = inputEl.value;
    const pos = inputEl.selectionStart ?? val.length;
    const before = val.slice(0, pos);

    // Match a @ or # token that starts at the beginning or after whitespace.
    // Captures: [1] = trigger char, [2] = query so far (may be empty).
    const m = before.match(/(^|[\s>])([@#])([\w\-]*)$/);
    if (!m) {
      this._dismissAutocomplete();
      return;
    }

    const trigger = m[2];
    const query = m[3].toLowerCase();
    const triggerStart = pos - m[2].length - m[3].length;
    const replaceEnd = pos;

    let items = [];
    if (trigger === "@") {
      // Build a deduplicated list of mentionable names from contacts + nodes.
      const seen = new Set();
      const candidates = [
        ...this._discoveredContacts,
        ...this._discoveredNodes,
      ];
      for (const c of candidates) {
        const name = c.name;
        if (!name || seen.has(name)) continue;
        if (query && !name.toLowerCase().includes(query)) continue;
        seen.add(name);
        items.push({
          label: name,
          hint: c.pubkey_prefix ? c.pubkey_prefix.slice(0, 6) : "",
          insert: `@[${name}] `,
        });
      }
    } else {
      // # channels
      for (const c of this._discoveredChannels) {
        const raw = c.name || "";
        const display = raw.startsWith("#") ? raw : `#${raw}`;
        if (query && !raw.toLowerCase().includes(query)) continue;
        items.push({
          label: display,
          hint: `idx ${c.idx}`,
          insert: `${display} `,
        });
      }
    }

    if (!items.length) {
      this._dismissAutocomplete();
      return;
    }

    this._autocomplete = { trigger, items, idx: 0, triggerStart, replaceEnd };
    this._renderAutocomplete(inputEl);
  }

  _renderAutocomplete(inputEl) {
    const popup = this.shadowRoot.getElementById("autocomplete-popup");
    if (!popup) return;
    const ac = this._autocomplete;
    if (!ac || !ac.items.length) {
      popup.hidden = true;
      return;
    }

    popup.hidden = false;
    popup.innerHTML = ac.items
      .map(
        (item, i) =>
          `<div class="autocomplete-item" aria-selected="${i === ac.idx}" data-idx="${i}">
        <span class="ac-label">${esc(item.label)}</span>
        ${item.hint ? `<span class="ac-hint">${esc(item.hint)}</span>` : ""}
      </div>`,
      )
      .join("");

    // Scroll selected item into view inside the popup.
    const selected = popup.querySelector(`[data-idx="${ac.idx}"]`);
    if (selected) selected.scrollIntoView({ block: "nearest" });

    // Wire click handlers.
    popup.querySelectorAll(".autocomplete-item").forEach((row) => {
      row.addEventListener("mousedown", (e) => {
        // mousedown fires before blur; prevent input losing focus.
        e.preventDefault();
        const i = parseInt(row.dataset.idx, 10);
        this._autocomplete.idx = i;
        const inp = this.shadowRoot.querySelector(".msg-input");
        if (inp) this._selectAutocomplete(inp);
      });
    });
  }

  _selectAutocomplete(inputEl) {
    const ac = this._autocomplete;
    if (!ac) return;
    const item = ac.items[ac.idx];
    if (!item) {
      this._dismissAutocomplete();
      return;
    }

    const val = inputEl.value;
    // Recalculate replaceEnd from current cursor (user may have typed more).
    const curPos = inputEl.selectionStart ?? ac.replaceEnd;
    const newVal =
      val.slice(0, ac.triggerStart) + item.insert + val.slice(curPos);
    inputEl.value = newVal;
    const newCursor = ac.triggerStart + item.insert.length;
    inputEl.selectionStart = inputEl.selectionEnd = newCursor;

    this._dismissAutocomplete();
    inputEl.focus();
    // Re-check for a new trigger immediately after insertion.
    this._updateAutocomplete(inputEl);
  }

  _dismissAutocomplete() {
    this._autocomplete = null;
    const popup = this.shadowRoot?.getElementById("autocomplete-popup");
    if (popup) popup.hidden = true;
  }

  // ── Settings modal ───────────────────────────────────────────────
  // ── Advert popover ────────────────────────────────────────────────
  // Sends a MeshCore advertisement (the "I exist" beacon used for contact
  // discovery and routing-table refresh) via meshcore.execute_command:
  //   send_advert            → flood mode (default; reaches every neighbour
  //                            who'll re-broadcast it)
  //   send_advert false      → zero-hop (only direct neighbours; quiet)
  _toggleAdvertMenu() {
    this._advertOpen = !this._advertOpen;
    this._renderAdvertPopover();
  }

  _closeAdvertMenu() {
    if (!this._advertOpen) return;
    this._advertOpen = false;
    this._renderAdvertPopover();
  }

  _renderAdvertPopover() {
    const anchor = this.shadowRoot.getElementById("header-actions");
    if (!anchor) return;
    // Remove any existing popover first.
    const old = anchor.querySelector(".advert-popover");
    if (old) old.remove();
    if (!this._advertOpen) {
      // Drop the global click-away listener if no longer needed.
      if (this._advertCloseHandler) {
        document.removeEventListener("click", this._advertCloseHandler, true);
        this._advertCloseHandler = null;
      }
      return;
    }

    const lastSent = this._lastAdvertSent
      ? `Last sent ${relativeTime(this._lastAdvertSent)} ago`
      : "Not sent yet from this card";
    const popover = document.createElement("div");
    popover.className = "advert-popover";
    popover.innerHTML = `
      <h5>Send advertisement</h5>
      ${button("Flood advert", 'data-mode="flood"', { disabled: this._advertSending })}
      <div class="desc">Reaches every node via repeaters</div>
      ${button("Zero-hop advert", 'data-mode="zero-hop"', { disabled: this._advertSending })}
      <div class="desc">Only direct neighbours, no relay</div>
      <div class="last-sent">${esc(lastSent)}</div>`;
    anchor.appendChild(popover);

    popover.querySelectorAll("[data-mode]").forEach((b) => {
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        const flood = b.dataset.mode === "flood";
        this._sendAdvert(flood);
      });
    });

    // Click-away to close (capture phase so it fires before any inner handler).
    if (!this._advertCloseHandler) {
      this._advertCloseHandler = (ev) => {
        const path = ev.composedPath ? ev.composedPath() : [];
        if (
          !path.includes(popover) &&
          !path.includes(anchor.querySelector(".advert-btn"))
        ) {
          this._closeAdvertMenu();
        }
      };
      // Defer registration so the opening click doesn't immediately close it.
      setTimeout(() => {
        document.addEventListener("click", this._advertCloseHandler, true);
      }, 0);
    }
  }

  async _sendAdvert(flood) {
    if (!this._hass) return;
    if (this._advertSending) return;
    this._advertSending = true;

    // Visual feedback: pulse the antenna icon while in-flight.
    const antennaBtn = this.shadowRoot.querySelector(".advert-btn");
    if (antennaBtn) antennaBtn.classList.add("broadcasting");
    this._renderAdvertPopover();

    const cmd = flood ? "send_advert true" : "send_advert false";
    try {
      await this._exec(cmd);
      this._lastAdvertSent = Date.now();
      this._toast(
        flood ? "📡 Flood advert sent" : "📍 Zero-hop advert sent");
    } catch (err) {
      const msg = err?.message || err?.error || String(err) || "unknown error";
      this._toast(`Advert failed: ${msg}`);
      console.error("meshcore-chat-card: send_advert failed", err);
    } finally {
      this._advertSending = false;
      if (antennaBtn) antennaBtn.classList.remove("broadcasting");
      this._closeAdvertMenu();
    }
  }

  _toast(text) {
    notify(this, text);
  }

  async _fetchDeviceSettings() {
    if (!this._hass) return;
    this._deviceSettings = { ...this._deviceSettings, loading: true };
    if (this._pane === "settings" && this._settingsTab === "device")
      this._renderSettingsPanel();

    // Read values from HA entity states/attributes synchronously — no commands needed.
    const states = this._hass.states || {};
    const prefix =
      this._devicePrefix ||
      this._config.device_prefix ||
      this._settings.device_prefix;
    let attrFirmware = null,
      attrHardware = null,
      attrPublicKey = null;
    let sensorFreq = null,
      sensorBw = null,
      sensorSf = null;
    let sensorTx = null,
      sensorLat = null,
      sensorLon = null;
    if (prefix) {
      for (const [id, st] of Object.entries(states)) {
        const isSensor = id.startsWith(`sensor.meshcore_${prefix}_`);
        const isBinary = id.startsWith(`binary_sensor.meshcore_${prefix}`);
        if (!isSensor && !isBinary) continue;
        const a = st.attributes || {};
        const v = st.state;
        if (!attrFirmware && (a.firmware_version || a.fw_build || a.ver))
          attrFirmware =
            String(a.firmware_version ?? a.fw_build ?? a.ver).trim() || null;
        if (!attrHardware && (a.hardware || a.model || a.board))
          attrHardware =
            String(a.hardware ?? a.model ?? a.board).trim() || null;
        if (!attrPublicKey && a.public_key && a.public_key.length > 12)
          attrPublicKey = String(a.public_key).trim() || null;
        if (isSensor && v != null && v !== "unavailable" && v !== "unknown") {
          const base = `sensor.meshcore_${prefix}_`;
          const slug = (metric) =>
            id === `${base}${metric}` || id.startsWith(`${base}${metric}_`);
          const n = parseFloat(v);
          if (!isNaN(n)) {
            if (!sensorFreq && slug("frequency")) sensorFreq = n;
            if (!sensorBw && slug("bandwidth")) sensorBw = n;
            if (!sensorSf && slug("spreading_factor")) sensorSf = n;
            if (!sensorTx && slug("tx_power")) sensorTx = n;
            if (!sensorLat && slug("latitude")) sensorLat = n;
            if (!sensorLon && slug("longitude")) sensorLon = n;
          }
        }
      }
    }

    // Most settings have no sensor, so ask the companion itself. Only
    // administrators may, and only the Device tab needs it.
    const wantDevice =
      this._isAdmin &&
      this._pane === "settings" &&
      this._settingsTab === "device";

    const [entriesR, devicesR, deviceR] = await Promise.allSettled([
      this._hass.connection.sendMessagePromise({
        type: "config_entries/get",
        domain: "meshcore",
      }),
      this._hass.connection.sendMessagePromise({
        type: "config/device_registry/list",
      }),
      wantDevice ? this._readCompanionSettings() : null,
    ]);
    const reported = (deviceR.status === "fulfilled" && deviceR.value) || {};
    const pathHashMode =
      this._companionSensor("companion_prefix")?.attributes?.path_hash_mode;

    // Connection type from config entries
    let connectionType = this._deviceSettings.connectionType;
    if (entriesR.status === "fulfilled") {
      const entries = Array.isArray(entriesR.value)
        ? entriesR.value
        : (entriesR.value?.result ?? []);
      const entryId = this._entryId;
      const entry = entryId
        ? entries.find((e) => e.entry_id === entryId)
        : (entries.find((e) => e.domain === "meshcore") ?? entries[0]);
      if (entry) {
        const d = entry.data || {};
        if (d.host) connectionType = `TCP — ${d.host}:${d.port ?? 4403}`;
        else if (d.device) connectionType = `USB — ${d.device}`;
        else if (d.address) connectionType = `BLE — ${d.address}`;
        else if (d.connection_type || d.type)
          connectionType = String(d.connection_type ?? d.type);
        else connectionType = entry.title ?? "—";
      }
    }

    const cleanHaName = (s) => {
      if (!s) return null;
      return (
        s
          .replace(/^meshcore\s+/i, "")
          .replace(/\s*\([0-9a-f]{6,}\)\s*$/i, "")
          .trim() || null
      );
    };

    // Device registry — sw_version = firmware, model = hardware, name = device name
    let regFirmware = null,
      regHardware = null,
      regDeviceName = null;
    if (devicesR.status === "fulfilled") {
      const devices =
        devicesR.value?.devices ??
        devicesR.value?.result?.devices ??
        devicesR.value ??
        [];
      const cfgEntries =
        entriesR.status === "fulfilled"
          ? Array.isArray(entriesR.value)
            ? entriesR.value
            : (entriesR.value?.result ?? [])
          : [];
      const entryId = this._entryId;
      const meshcoreEntryIds = new Set(
        cfgEntries
          .filter((e) => e.domain === "meshcore")
          .map((e) => e.entry_id),
      );
      const dev =
        Array.isArray(devices) &&
        devices.find(
          (d) =>
            (entryId && d.config_entries?.includes(entryId)) ||
            (!entryId &&
              d.config_entries?.some?.((e) => meshcoreEntryIds.has(e))),
        );
      if (dev) {
        regFirmware = dev.sw_version
          ? String(dev.sw_version).trim() || null
          : null;
        regHardware = dev.model ? String(dev.model).trim() || null : null;
        regDeviceName = cleanHaName(String(dev.name_by_user ?? dev.name ?? ""));
      }
    }

    // Config entry title as device name fallback
    const cfgEntryTitle = (() => {
      if (entriesR.status !== "fulfilled") return null;
      const entries = Array.isArray(entriesR.value)
        ? entriesR.value
        : (entriesR.value?.result ?? []);
      const entryId = this._entryId;
      const entry = entryId
        ? entries.find((e) => e.entry_id === entryId)
        : entries.find((e) => e.domain === "meshcore");
      return cleanHaName(entry?.title ? String(entry.title) : "");
    })();

    // Friendly name from binary_sensor.meshcore_<prefix>_messages
    const sensorFriendlyName = (() => {
      if (!prefix) return null;
      const st = states[`binary_sensor.meshcore_${prefix}_messages`];
      if (!st) return null;
      return cleanHaName(
        (st.attributes?.friendly_name || "").replace(/\s*messages\s*$/i, ""),
      );
    })();

    this._deviceSettings = {
      ...this._deviceSettings,
      loading: false,
      deviceName:
        regDeviceName ??
        sensorFriendlyName ??
        cfgEntryTitle ??
        this._deviceSettings.deviceName,
      firmware: regFirmware ?? attrFirmware ?? this._deviceSettings.firmware,
      hardware: regHardware ?? attrHardware ?? this._deviceSettings.hardware,
      publicKey: attrPublicKey ?? this._deviceSettings.publicKey,
      connectionType,
      radioFreq: sensorFreq ?? this._deviceSettings.radioFreq,
      radioBw: sensorBw ?? this._deviceSettings.radioBw,
      radioSf: sensorSf ?? this._deviceSettings.radioSf,
      txPower: sensorTx ?? this._deviceSettings.txPower,
      lat: sensorLat ?? this._deviceSettings.lat,
      lon: sensorLon ?? this._deviceSettings.lon,
      pathHashMode: pathHashMode ?? this._deviceSettings.pathHashMode,
      ...reported,
    };
    if (this._pane === "settings" && this._settingsTab === "device")
      this._renderSettingsPanel();
  }

  _commitSettings() {
    const d = this._draftSettings || {};
    const cleanChannels = (this._draftChannels || [])
      .map((c) => ({
        idx: parseInt(c.idx, 10),
        name: String(c.name || "").trim(),
      }))
      .filter((c) => Number.isInteger(c.idx) && c.idx >= 0 && c.name);
    const cleanContacts = (this._draftContacts || [])
      .map((c) => ({
        pubkey_prefix: String(c.pubkey_prefix || "")
          .trim()
          .toLowerCase(),
        name: String(c.name || "").trim(),
      }))
      .filter((c) => c.pubkey_prefix.length >= 6 && c.name);

    this._settings = {
      node_name: String(d.node_name || "").trim(),
      device_prefix:
        String(d.device_prefix || "")
          .trim()
          .toLowerCase() || undefined,
      entry_id: String(d.entry_id || "").trim() || undefined,
      max_messages: Math.max(
        20,
        Math.min(2000, parseInt(d.max_messages, 10) || 200),
      ),
      history_hours: Math.max(
        1,
        Math.min(720, parseInt(d.history_hours, 10) || 24),
      ),
      default_pane: d.default_pane === "nodes" ? "nodes" : "chats",
      compact: !!d.compact,
      height: String(d.height || "").trim() || undefined,
      show_hops: d.show_hops !== false && d.show_hops !== "false",
      max_repeaters: Math.max(
        1,
        Math.min(20, parseInt(d.max_repeaters, 10) || 4),
      ),
      litescope_auto_resend: !!d.litescope_auto_resend,
      litescope_resend_delay: Math.max(
        20,
        Math.min(600, parseInt(d.litescope_resend_delay, 10) || 60),
      ),
      litescope_max_resends: Math.max(
        1,
        Math.min(3, parseInt(d.litescope_max_resends, 10) || 1),
      ),
      litescope_min_hops: Math.max(
        0,
        Math.min(10, parseInt(d.litescope_min_hops ?? 1, 10) || 0),
      ),
      max_message_bytes: parseMaxMessageBytes(d.max_message_bytes),
      channels: cleanChannels,
      contacts: cleanContacts,
    };
    this._showHops = this._settings.show_hops;
    this._applyHopsVisibility();
    this._saveSettings();
    this._mergeSettingsIntoConfig();
    this._applyHeightVar();

    this._discoverFromHass();
    // Re-render with settings pane still active.
    this._render();
    this._settingsSavedAt = Date.now();
    this._renderSettingsPanel();
    if (this._savedPillTimer) clearTimeout(this._savedPillTimer);
    this._savedPillTimer = setTimeout(() => {
      this._settingsSavedAt = null;
      if (this._pane === "settings") this._renderSettingsPanel();
    }, 4000);
    this._toast("✓ Settings saved");
  }

  async _commitChannelsToDevice() {
    this._applyStatus = null;
    if (!this._hass || !this._draftChannels) {
      this._applyStatus = { ok: 0, fail: 0, errors: [], skipped: "no draft" };
      return this._applyStatus;
    }

    // Sequential — running set_channel in parallel can race the integration's
    // post-set_channel get_channel refresh and confuse the SDK's ack tracking.
    const status = {
      ok: 0,
      fail: 0,
      invalid: 0,
      unchanged: 0,
      errors: [],
      applied: [],
      keys: [], // private channel keys to show: { idx, name, key, note }
    };
    let attempted = 0;
    for (const c of this._draftChannels) {
      const rawIdx = c.idx;
      const idx = parseInt(rawIdx, 10);
      const name = String(c.name || "").trim();
      // Distinguish empty/invalid rows from real failures so the heading
      // stays honest. Empty-name rows are the typical "I clicked + Add but
      // didn't type yet" case — flag them so the user knows what's wrong.
      if (!Number.isInteger(idx) || idx < 0 || idx > 255) {
        status.invalid++;
        status.errors.push(
          `row "${c.name || ""}" (idx=${rawIdx ?? "?"}): invalid index — must be an integer 0..255`,
        );
        continue;
      }
      if (!name) {
        status.invalid++;
        status.errors.push(
          `idx ${idx}: name is empty — type a channel name (e.g. #meteo)`,
        );
        continue;
      }
      // "Match" the device list (preferred truth) first, falling back to the
      // card's discovered list. We only skip if BOTH agree the row already
      // matches — a row that's only in _discoveredChannels but missing from
      // get_channels is treated as needing apply (covers freshly-edited rows
      // that haven't propagated yet).
      const typedKey = String(c.key || "").trim();
      const onDevice = (this._serviceChannels || []).find((x) => x.idx === idx);
      if (!typedKey && onDevice && onDevice.name === name) {
        status.unchanged++;
        continue;
      }
      const existing = this._discoveredChannels.find((x) => x.idx === idx);
      if (!typedKey && existing && existing.name === name && onDevice) {
        // Already on device with the same name — nothing to do.
        status.unchanged++;
        continue;
      }
      attempted++;
      try {
        const isPrivate = (n) => !n.startsWith("#") && !isPublicName(n);
        let secret,
          note = "";
        if (!typedKey && onDevice && isPrivate(onDevice.name) && isPrivate(name)) {
          // Renaming a private channel: a new key would cut off its members.
          secret = await this._readChannelKey(idx);
          note = "kept its existing key";
        } else {
          const res = await channelKeyFor(name, typedKey);
          secret = res.key;
          if (res.generated) note = "new random key";
        }
        await this._exec(`set_channel ${idx} ${quoteArg(name)} ${secret}`);
        if (note) status.keys.push({ idx, name, key: secret, note });
        status.ok++;
        status.applied.push({ idx, name });
      } catch (err) {
        status.fail++;
        const msg =
          err?.message || err?.error || JSON.stringify(err) || "unknown error";
        status.errors.push(`idx ${idx} "${name}": ${msg}`);
        console.error(
          `meshcore-chat-card: set_channel ${idx} "${name}" failed`,
          err,
        );
      }
    }

    if (attempted === 0) {
      if (status.invalid > 0) {
        status.note = `Nothing to apply — ${status.invalid} row${status.invalid === 1 ? " is" : "s are"} invalid. Fix highlighted row${status.invalid === 1 ? "" : "s"} below.`;
      } else if (status.unchanged > 0) {
        status.note = `Nothing to apply — all ${status.unchanged} row${status.unchanged === 1 ? "" : "s"} already match the device.`;
      } else {
        status.note = "Nothing to apply — no channel rows.";
      }
    }

    if (status.ok) {
      // Poll get_channels until every applied idx shows up — the integration's
      // post-set_channel get_channel + async_set_updated_data is fast but not
      // synchronous, and a single 250 ms wait isn't always enough.
      const wantIdxs = new Set(status.applied.map((a) => a.idx));
      let confirmed = new Set();
      for (let attempt = 0; attempt < 6; attempt++) {
        await new Promise((r) => setTimeout(r, attempt === 0 ? 250 : 500));
        await this._refreshChannelsFromService();
        confirmed = new Set(
          (this._serviceChannels || [])
            .filter((s) => wantIdxs.has(s.idx))
            .map((s) => s.idx),
        );
        if (confirmed.size === wantIdxs.size) break;
      }
      const missing = [...wantIdxs].filter((i) => !confirmed.has(i));
      if (missing.length) {
        for (const i of missing) {
          const a = status.applied.find((x) => x.idx === i);
          status.errors.push(
            `idx ${i} "${a?.name || ""}": set_channel returned but the channel is still not reported by the device after retries (the radio may not have persisted it).`,
          );
          status.fail++;
          status.ok = Math.max(0, status.ok - 1);
        }
      }
    }

    this._applyStatus = status;
    return status;
  }

  _renderSettingsPanel() {
    const root = this.shadowRoot.getElementById("panel-settings");
    if (!root) return;

    const tab = this._settingsTab;
    const d = this._draftSettings || {};

    const TABS = ["general", "device", "channels", "contacts", "about"];
    const tabsHtml = tabs(
      TABS.map((id) => ({
        id,
        label: id.charAt(0).toUpperCase() + id.slice(1),
      })),
      tab,
      "settings-tabs",
    );

    let body = "";
    if (tab === "general") body = this._renderGeneralForm(d);
    else if (tab === "device") body = this._renderDevicePane();
    else if (tab === "channels") body = this._renderChannelsEditor();
    else if (tab === "contacts") body = this._renderContactsEditor();
    else if (tab === "about") body = this._renderAboutPane();

    const footerHtml = `
      <div class="modal-footer">
        ${
          this._settingsSavedAt && Date.now() - this._settingsSavedAt < 4000
            ? `<span class="saved-pill">✓ Saved</span>`
            : ""
        }
        ${
          tab === "channels"
            ? button("Apply to device", 'data-action="apply-channels-device"')
            : ""
        }
        <div class="spacer"></div>
        ${button("Save", 'data-action="save-settings"', { kind: "primary" })}
      </div>`;

    root.innerHTML = `${tabsHtml}<div class="modal-body">${body}</div>${footerHtml}`;

    // Tab switching
    hydrate(root, this._hass);
    onTab(root, (newTab) => {
      if (!newTab || newTab === this._settingsTab) return;
      this._captureFormDraft(root);
      if (newTab !== "channels") this._applyStatus = null;
      if (newTab !== "contacts") this._contactStatus = null;
      this._navigate({ pane: "settings", tab: newTab }, { replace: true });
    });

    // Save
    root
      .querySelector('[data-action="save-settings"]')
      .addEventListener("click", () => {
        this._captureFormDraft(root);
        this._commitSettings();
      });

    // Apply channels to device (only when on channels tab)
    const applyBtn = root.querySelector(
      '[data-action="apply-channels-device"]',
    );
    if (applyBtn)
      applyBtn.addEventListener("click", async () => {
        this._captureFormDraft(root);
        applyBtn.disabled = true;
        applyBtn.textContent = "Applying…";
        try {
          await this._commitChannelsToDevice();
        } finally {
          applyBtn.disabled = false;
          applyBtn.textContent = "Apply to device";
          // Re-sync draft against just-refreshed _discoveredChannels and
          // re-render the modal so success/error banner + new names show.
          if (this._applyStatus?.ok) {
            // For successfully-applied rows, mirror them back into the draft so
            // they no longer look "different from device" (avoids re-applying).
            for (const a of this._applyStatus.applied || []) {
              const row = (this._draftChannels || []).find(
                (r) => parseInt(r.idx, 10) === a.idx,
              );
              if (row) {
                row.name = a.name;
                row.key = "";
              }
            }
            // Also seed any newly-discovered channels into the draft.
            for (const ch of this._discoveredChannels) {
              if (
                !(this._draftChannels || []).find(
                  (r) => parseInt(r.idx, 10) === ch.idx,
                )
              ) {
                this._draftChannels.push({ idx: ch.idx, name: ch.name });
              }
            }
          }
          this._renderSettingsPanel();
        }
      });

    this._wireFormHandlers(root);
  }

  _renderGeneralForm(d) {
    const text = (name, label, helper, value = d[name]) =>
      field(`name="${name}"`, { label, helper, value });
    const number = (name, label, min, max, value, helper, unit) =>
      field(`name="${name}"`, { type: "number", label, helper, value, min, max, unit });
    const toggle = (name, label, on) =>
      field(`name="${name}"`, { type: "boolean", label, value: !!on });
    return `
      <div class="form" data-form="general">
        <div class="row">
          ${text("device_prefix", "Device pubkey prefix", "First 6 hex characters of the public key. Auto-detected when empty.")}
          ${text("entry_id", "Entry ID", "Only needed with multiple MeshCore devices configured.")}
        </div>
        <div class="row">
          ${field('name="default_pane"', {
            type: "select",
            label: "Default tab",
            options: [
              ["chats", "Chats"],
              ["nodes", "Nodes"],
            ],
            value: d.default_pane === "nodes" ? "nodes" : "chats",
          })}
          ${number("history_hours", "History", 1, 720, d.history_hours || 24, "How far back to load from the logbook.", "h")}
        </div>
        <div class="row">
          ${number("max_messages", "Max messages per chat", 20, 2000, d.max_messages || 200)}
          ${number("max_repeaters", "Max repeater chips", 1, 20, d.max_repeaters ?? 4, "Repeater names shown below a message before +N.")}
        </div>
        <div class="row">
          ${text("max_message_bytes", "Max message bytes", "auto, or a number of UTF-8 bytes. Auto is 160, minus your node name and 2 for channel messages.", d.max_message_bytes ?? "auto")}
          ${text("height", "Card height", "Any CSS length, e.g. 700px or 80vh. Empty is 600px.")}
        </div>
        ${toggle("compact", "Compact row spacing", d.compact)}
        ${toggle("show_hops", "Show hops and repeater info under messages", d.show_hops !== false)}
        <h3>LiteScope</h3>
        <div class="help">${
          this._ls
            ? `Connected to <a href="${esc(this._ls.url)}" target="_blank" rel="noopener noreferrer">${esc(this._ls.url)}</a>. Channel messages you send are looked up there to show how many observers heard them and over how many hops.`
            : `Not connected. To show how far your channel messages travel, set the address of a <a href="https://github.com/RikoDEV/litescope" target="_blank" rel="noopener noreferrer">LiteScope</a> analyzer under Settings → Devices &amp; Services → MeshCore Companion Cards → Configure.`
        }</div>
        ${toggle("litescope_auto_resend", "Resend a channel message that was not heard, or did not travel far enough", d.litescope_auto_resend)}
        <div class="row">
          ${number("litescope_min_hops", "Minimum hops", 0, 10, d.litescope_min_hops ?? 1, "Resend when the longest path is shorter. 0: only when not seen at all.")}
          ${number("litescope_resend_delay", "Wait before resending", 20, 600, d.litescope_resend_delay || 60, "Also the pause between two resends.", "s")}
          ${number("litescope_max_resends", "Resends at most", 1, 3, d.litescope_max_resends || 1, "Each resend is a new message on air.")}
        </div>
      </div>`;
  }

  _renderChannelsEditor() {
    // A channel is "stale" only when ALL of these hold:
    //   1. We actually have a device-truth list (get_channels worked).
    //   2. The idx is missing from that list.
    //   3. The idx WAS present in discovery when the modal opened — i.e. it's
    //      an orphan from a prior session, not a row the user just typed in
    //      via "+ Add channel" and is in the middle of editing.
    const haveDeviceList = !!(
      this._serviceChannels && this._serviceChannels.length
    );
    const knownAtOpen = this._knownChannelIdxsAtOpen || new Set();
    const isStale = (idx) => {
      const i = parseInt(idx, 10);
      if (!Number.isInteger(i)) return false;
      if (!haveDeviceList) return false;
      if (!knownAtOpen.has(i)) return false;
      return !this._serviceChannels.find((sc) => sc.idx === i);
    };

    const items = (this._draftChannels || [])
      .map((c, i) => {
        const stale = isStale(c.idx);
        const idxNum = parseInt(c.idx, 10);
        const nameStr = String(c.name || "").trim();
        const idxInvalid =
          !Number.isInteger(idxNum) || idxNum < 0 || idxNum > 255;
        const nameInvalid = !nameStr;
        const cls = [
          stale ? "stale" : "",
          idxInvalid || nameInvalid ? "invalid" : "",
        ]
          .filter(Boolean)
          .join(" ");
        // Keys can only be read back for channels that exist on the device.
        const canShowKey =
          this._isAdmin &&
          nameStr &&
          !nameStr.startsWith("#") &&
          !isPublicName(nameStr) &&
          !!this._serviceChannels?.find(
            (sc) => sc.idx === idxNum && sc.name === nameStr,
          );
        return `
      <div class="item channel ${cls}" data-row="${i}">
        ${field('name="idx"', { type: "number", min: 0, max: 255, label: "Index", value: c.idx, helper: idxInvalid ? "0–255" : undefined })}
        ${field('name="name"', { label: "Name", placeholder: "#channel-name", value: c.name, helper: nameInvalid ? "Required" : undefined })}
        ${field('name="key"', { label: "Key (private channels)", value: c.key })}
        ${
          stale
            ? `<span class="stale-pill" title="Not present on the device">stale</span>`
            : canShowKey
              ? button("Show key", `data-action="show-channel-key" data-idx="${idxNum}"`, { kind: "plain" })
              : "<span></span>"
        }
        ${iconButton("mdi:delete", "Remove from list", `class="remove" data-remove="${i}"`)}
      </div>`;
      })
      .join("");

    // Stale-entity cleanup section: every channel binary_sensor whose idx
    // isn't reported by get_channels is an orphan in HA's entity registry.
    // The integration doesn't auto-delete these, so offer Hide and Delete.
    let cleanupSection = "";
    if (haveDeviceList && this._devicePrefix) {
      const dev = this._devicePrefix;
      const liveIdxSet = new Set(this._serviceChannels.map((s) => s.idx));
      const orphans = [];
      for (const id of Object.keys(this._hass?.states || {})) {
        const m = id.match(
          new RegExp(`^binary_sensor\\.meshcore_${dev}_ch_(\\d+)_messages$`),
        );
        if (!m) continue;
        const idx = parseInt(m[1], 10);
        if (liveIdxSet.has(idx)) continue;
        const name =
          this._chatNameFromEntity(id, this._hass.states[id]) ||
          `Channel ${idx}`;
        orphans.push({ idx, name, entity_id: id });
      }
      orphans.sort((a, b) => a.idx - b.idx);
      if (orphans.length) {
        const rows = orphans
          .map(
            (o) => `
          <div class="orphan-row">
            <div>
              <span class="orphan-name">${esc(o.name)}</span>
              <span class="orphan-meta">idx ${o.idx} · ${esc(o.entity_id)}</span>
            </div>
            <div class="orphan-actions">
              ${button("Hide", `data-action="hide-orphan" data-key="ch:${o.idx}"`, { kind: "plain" })}
              ${button("Delete entity", `data-action="delete-orphan" data-entity="${esc(o.entity_id)}" data-key="ch:${o.idx}"`, { kind: "danger" })}
            </div>
          </div>`,
          )
          .join("");
        cleanupSection = `
          <hr/>
          <div class="orphan-section">
            <div class="orphan-title">Stale channel entities (${orphans.length})</div>
            <div class="help">
              These <code>binary_sensor.*_messages</code> entities still exist
              in Home Assistant but the matching channel is no longer
              configured on your MeshCore device. <b>Hide</b> just removes the
              row from this card. <b>Delete entity</b> permanently removes it
              from HA's entity registry — irreversible.
            </div>
            <div class="orphan-list">${rows}</div>
          </div>`;
      }
    }

    let banner = "";
    const s = this._applyStatus;
    if (s) {
      const totalProblems = (s.fail || 0) + (s.invalid || 0);
      const cls = totalProblems > 0 ? (s.ok > 0 ? "warning" : "error") : "success";
      const heading =
        totalProblems > 0
          ? s.ok > 0
            ? `Applied ${s.ok} channel(s); ${totalProblems} not applied.`
            : `Failed to apply (${totalProblems} issue${totalProblems === 1 ? "" : "s"}).`
          : s.ok > 0
            ? `Applied ${s.ok} channel(s) to the device.`
            : s.note || "Nothing to apply.";
      const errList = s.errors?.length
        ? `<ul>${s.errors.map((e) => `<li>${esc(e)}</li>`).join("")}</ul>`
        : "";
      const keyList = s.keys?.length
        ? `<ul>${s.keys.map((k) => `<li>${esc(k.name)} (${esc(k.note)}): <code class="channel-key">${esc(k.key)}</code></li>`).join("")}</ul>
           <div class="help">Anyone with the name and key can read the channel. Share them over a secure channel.</div>`
        : "";
      banner = alertBox(cls, `${esc(heading)}${errList}${keyList}`);
    }

    return `
      <div class="form" data-form="channels">
        ${banner}
        <div class="help">
          Add or rename channels. <b>Save</b> stores the layout in this card.
          <b>Apply to device</b> additionally runs
          <code>set_channel &lt;idx&gt; "&lt;name&gt;" &lt;key&gt;</code>
          on your MeshCore radio (via the <code>meshcore.execute_command</code> service)
          so the channel is created/renamed there too. Make sure the device is
          connected — failures are reported above.
        </div>
        <div class="help">
          <b>#hashtag</b> channels take their key from the name, so anyone can
          join them. Other names are private: enter the 32-character key to join
          one, or leave it empty to create one with a random key.
        </div>
        <div class="list-editor" data-list="channels">
          ${items || `<div class="empty">No channels — click below to add one.</div>`}
          ${button("Add channel", 'class="add-item" data-action="add-channel-row"')}
        </div>
        ${cleanupSection}
      </div>`;
  }

  _contactRow(c, onDevice) {
    const initials = (c.name[0] || "?").toUpperCase();
    const colour = colorForName(c.name);
    const pk = esc(c.pubkey_prefix || c.pubkey);
    const heard = c.heard
      ? `heard ${relativeTime(c.heard * 1000)} ago`
      : "last heard unknown";
    const btn = onDevice
      ? button("Remove", `data-action="remove-contact-device" data-pk="${pk}"`, { kind: "danger" })
      : button("Add", `data-action="add-contact-device" data-pk="${pk}"`) +
        button("Forget", `data-action="forget-contact" data-pk="${pk}"`, { kind: "danger" });
    return `<div class="contact-row">
      <div class="contact-avatar" style="${iconStyle(colour)}">${esc(initials)}</div>
      <div class="contact-info">
        <div class="contact-name">${esc(c.name)}</div>
        <div class="contact-meta">${esc(this._nodeTypeLabel(c.type))} · <code>${esc((c.pubkey || c.pubkey_prefix).slice(0, 12))}</code> · ${heard}</div>
      </div>${btn}</div>`;
  }

  // There can be thousands of contacts, and a row with its buttons is costly,
  // so rows are added as the list is scrolled.
  _mountContactLists(root) {
    this._contactObserver?.disconnect();
    const observer = (this._contactObserver = new IntersectionObserver(
      (entries) => {
        for (const e of entries) if (e.isIntersecting) e.target._more();
      },
    ));
    const places = (this._contactPlaces ||= {});
    root.querySelectorAll("[data-contacts]").forEach((list) => {
      const kind = list.dataset.contacts;
      const end = document.createElement("div");
      end.className = "contact-list-end";
      let items = [];
      let count = 0;
      end._more = (upTo = count + 30) => {
        end.insertAdjacentHTML(
          "beforebegin",
          items
            .slice(count, upTo)
            .map((c) => this._contactRow(c, kind === "device"))
            .join(""),
        );
        count = Math.min(items.length, Math.max(count, upTo));
        // Observing anew reports again if the end is still in view.
        observer.unobserve(end);
        if (count < items.length) observer.observe(end);
      };
      list._fill = (upTo = 30) => {
        const q = (this._contactSearch || "").trim().toLowerCase();
        items = (this._serviceContacts || []).filter(
          (c) =>
            c.added_to_node === (kind === "device") &&
            (!q || c.name.toLowerCase().includes(q) || c.pubkey.startsWith(q)),
        );
        count = 0;
        list.replaceChildren(end);
        end._more(upTo);
        if (!items.length)
          list.insertAdjacentHTML(
            "afterbegin",
            `<div class="empty-list">No contact matches.</div>`,
          );
      };
      // A refresh rebuilds the panel; stay where the user was.
      const place = places[kind];
      list._fill(place?.count);
      if (place) list.scrollTop = place.top;
      list.addEventListener("scroll", () => {
        places[kind] = { count, top: list.scrollTop };
      });
      list.addEventListener("click", (e) => {
        const btn = e.target.closest("[data-pk]");
        if (btn) this._contactAction(btn);
      });
    });
    root.querySelector("#contact-search")?.addEventListener("input", (e) => {
      this._contactSearch = e.target.value;
      this._contactPlaces = {};
      root.querySelectorAll("[data-contacts]").forEach((l) => l._fill());
    });
  }

  async _contactAction(btn) {
    const { pk, action } = btn.dataset;
    const id = pk.slice(0, 12);
    if (action === "forget-contact") {
      btn.disabled = true;
      this._forgetContacts(
        "remove_discovered_contact",
        { pubkey_prefix: pk.toLowerCase() },
        `Forgot contact ${id}.`,
      );
      return;
    }
    const adding = action === "add-contact-device";
    if (
      !adding &&
      !confirm(
        `Remove contact ${id} from the device?\n\nThis removes it from the radio's saved contact list. Discovered advert data is preserved — you can re-add it later if the contact still beacons.`,
      )
    )
      return;
    btn.disabled = true;
    btn.textContent = adding ? "Adding…" : "Removing…";
    const res = adding
      ? await this._addContactToDevice(pk)
      : await this._removeContactFromDevice(pk);
    this._contactStatus = res.ok
      ? {
          cls: "ok",
          text: adding
            ? `Added contact ${id} to the device.`
            : `Removed contact ${id} from the device.`,
        }
      : {
          cls: "err",
          text: `Failed to ${adding ? "add" : "remove"} ${id}: ${res.error}`,
        };
    this._toast(this._contactStatus.text);
    this._renderSettingsPanel();
  }

  _renderContactsEditor() {
    const haveLive = Array.isArray(this._serviceContacts);
    const live = this._serviceContacts || [];
    const onDevice = live.filter((c) => c.added_to_node);
    const discovered = live.filter((c) => !c.added_to_node);

    const banner = this._contactStatus
      ? alertBox(
          this._contactStatus.cls === "err" ? "error" : "success",
          esc(this._contactStatus.text),
        )
      : "";

    const pruneRow = (kind, count) =>
      count && this._isAdmin
        ? `<div class="contact-cleanup">
            ${field(`data-prune-days="${kind}"`, { type: "number", min: 1, max: 3650, value: this._pruneDays[kind], label: "Not heard for", unit: "days" })}
            ${button(this._pruneLabel(kind), `data-prune="${kind}"`, { kind: "danger" })}
          </div>`
        : "";
    const deviceSection = `
      <div class="contact-section">
        <div class="section-head">
          <span>On device (${onDevice.length})</span>
          ${button("Refresh", 'data-action="refresh-contacts"', { kind: "plain" })}
        </div>
        ${pruneRow("device", onDevice.length)}
        ${
          onDevice.length
            ? `<div class="contact-list" data-contacts="device"></div>`
            : `<div class="empty-list" style="padding:14px">${haveLive ? "No contacts saved on this device yet." : "Loading…"}</div>`
        }
      </div>`;

    const discoveredSection = `
      <div class="contact-section">
        <div class="section-head">
          <span>Discovered (${discovered.length})</span>
          <span class="help">Heard via advertisements but not saved.</span>
        </div>
        ${pruneRow("discovered", discovered.length)}
        ${
          discovered.length
            ? `<div class="contact-list" data-contacts="discovered"></div>`
            : `<div class="empty-list" style="padding:14px">No discovered contacts ${haveLive ? "" : "yet"}.</div>`
        }
      </div>`;

    const pinItems = (this._draftContacts || [])
      .map(
        (c, i) => `
      <div class="item contact" data-row="${i}">
        ${field('name="pubkey_prefix"', { label: "Public key prefix", value: c.pubkey_prefix })}
        ${field('name="name"', { label: "Display name", value: c.name })}
        ${iconButton("mdi:delete", "Remove", `class="remove" data-remove="${i}"`)}
      </div>`,
      )
      .join("");

    return `
      <div class="form" data-form="contacts">
        ${banner}
        ${
          live.length > 20
            ? field('id="contact-search"', { type: "search", label: "Search by name or public key", value: this._contactSearch })
            : ""
        }
        ${deviceSection}
        ${discoveredSection}
        <hr/>
        <div class="help">
          <b>Sidebar pins</b> below let you override a contact's display name in
          this card without touching the device. The pubkey prefix only needs to
          match the first ≥ 6 hex chars of the contact's public key.
        </div>
        <div class="list-editor" data-list="contacts">
          ${pinItems || `<div class="empty">No pinned overrides.</div>`}
          ${button("Add pin", 'class="add-item" data-action="add-contact-row"')}
        </div>
      </div>`;
  }

  _renderDevicePane() {
    const ds = this._deviceSettings;
    const loading = ds.loading;
    const disabled = loading;
    const apply = (attrs) => button("Apply", attrs, { disabled });
    const num = (id, label, value, min, max, unit) =>
      field(`id="${id}"`, { type: "number", label, value, min, max, unit, disabled });

    const selects = (section) =>
      DEVICE_SELECTS.filter((d) => d.section === section && ds[d.key] != null)
        .map((d) => {
          const options = [
            ...(d.options || [
              ["on", "On"],
              ["off", "Off"],
            ]),
          ];
          // Keep a value this card doesn't know instead of showing another one.
          if (!options.some(([v]) => v === ds[d.key]))
            options.push([ds[d.key], String(ds[d.key])]);
          return `
        <div class="dvc-field">
          <div class="dvc-row">
            ${field(`data-dev-select="${d.key}"`, { type: "select", label: d.label, options, value: ds[d.key], disabled })}
            ${apply(`data-dev-apply="${d.key}"`)}
          </div>
          ${d.help ? `<div class="help">${esc(d.help)}</div>` : ""}
        </div>`;
        })
        .join("");
    const section = (title, body) => `
      <div class="device-section">
        <div class="device-section-hdr">
          <span class="device-section-title">${title}</span>
        </div>${body}
      </div>`;

    // ── Info section ─────────────────────────────────────────────────────────
    const infoRows = [
      ["Firmware", ds.firmware ?? (loading ? "…" : "—")],
      ["Hardware", ds.hardware ?? (loading ? "…" : "—")],
      ["Connection", ds.connectionType ?? (loading ? "…" : "—")],
      [
        "Public key",
        ds.publicKey
          ? `<span class="device-pubkey" title="${esc(ds.publicKey)}">${esc(ds.publicKey.slice(0, 24))}…</span>`
          : loading
            ? "…"
            : "—",
      ],
    ]
      .map(
        ([k, v]) =>
          `<div class="kv"><div class="k">${esc(k)}</div><div class="v">${v}</div></div>`,
      )
      .join("");

    const infoSection = `
      <div class="device-section">
        <div class="device-section-hdr">
          <span class="device-section-title">Device info</span>
          ${button("Refresh", 'id="device-refresh-btn"', { kind: "plain", disabled })}
        </div>
        <div class="dvc-field">
          <div class="dvc-row">
            ${field('id="device-name-input"', { label: "Device name", value: ds.deviceName, disabled })}
            ${apply('id="device-name-apply"')}
          </div>
          <div class="help">Name broadcast in mesh adverts. Max ${MC_MAX_NAME_BYTES} bytes; emoji and accented letters take more than one.</div>
        </div>
        <div class="device-info-grid">${infoRows}</div>
      </div>`;

    // ── Radio section ────────────────────────────────────────────────────────
    const radioSection = `
      <div class="device-section">
        <div class="device-section-hdr">
          <span class="device-section-title">Radio</span>
        </div>
        <div class="radio-group">
          ${num("radio-freq", "Frequency", ds.radioFreq, 150, 2500, "MHz")}
          ${num("radio-bw", "Bandwidth", ds.radioBw, 7, 500, "kHz")}
          ${num("radio-sf", "Spreading factor", ds.radioSf, 5, 12)}
          ${num("radio-cr", "Coding rate", ds.radioCr, 5, 8)}
          ${
            ds.repeat != null
              ? field('id="radio-repeat"', { type: "select", label: "Repeat", options: [[0, "Off"], [1, "On"]], value: ds.repeat ? 1 : 0, disabled })
              : ""
          }
          ${apply('id="radio-apply"')}
        </div>
        <div class="help">Applies at once: a wrong value cuts the companion off from the mesh.${ds.repeat != null ? " Repeat relays other nodes’ packets; the firmware allows it only on certain frequencies." : ""}</div>
        <div class="dvc-field">
          <div class="dvc-row">
            ${num("tx-power", "TX power", ds.txPower, 0, ds.maxTxPower ?? 22, "dBm")}
            ${apply('id="tx-power-apply"')}
          </div>
          <div class="help">LoRa chip TX power. Check your hardware docs.</div>
        </div>
        ${
          ds.airtimeFactor != null && ds.rxDelay != null
            ? `<div class="radio-group">
          ${num("tuning-duty", "Duty cycle", +(100000 / (1000 + ds.airtimeFactor)).toFixed(1), 1, 100, "%")}
          ${num("tuning-rxdelay", "RX delay base", ds.rxDelay / 1000, 0, 20)}
          ${apply('id="tuning-apply"')}
        </div>
        <div class="help">Duty cycle limits the share of time spent transmitting; local law may set a maximum. RX delay is experimental, 0 turns it off.</div>`
            : ""
        }
        ${selects("radio")}
      </div>`;

    // ── Location section ─────────────────────────────────────────────────────
    const locationSection = `
      <div class="device-section">
        <div class="device-section-hdr">
          <span class="device-section-title">Location</span>
        </div>
        <div class="radio-group">
          ${num("loc-lat", "Latitude", ds.lat, -90, 90, "°")}
          ${num("loc-lon", "Longitude", ds.lon, -180, 180, "°")}
          ${apply('id="loc-apply"')}
        </div>
        <div class="help">Decimal degrees. Used in mesh adverts and node map. Set to 0,0 to clear.</div>${selects("location")}
      </div>`;

    // ── Mesh section ─────────────────────────────────────────────────────────
    const autoAddBody =
      ds.autoAdd != null
        ? `
        <div class="auto-add">${AUTO_ADD_BITS.map(
          ([bit, label]) =>
            field(`data-autoadd-bit="${bit}"`, { type: "boolean", label, value: !!(ds.autoAdd & bit), disabled }),
        ).join("")}</div>
        <div class="radio-group">
          ${
            ds.autoAddHops != null
              ? num("autoadd-hops", "Hop limit", ds.autoAddHops, 0, 64)
              : ""
          }
          ${apply('id="autoadd-apply"')}
        </div>
        <div class="help">Which nodes the companion saves by itself when it hears their advert.${ds.autoAddHops != null ? " Hop limit: 0 is no limit, 1 is direct only, N allows up to N−1 hops." : ""}</div>`
        : "";
    const varsBody = Object.entries(ds.customVars || {})
      .map(
        ([k, v]) => `
        <div class="dvc-field">
          <div class="dvc-row">
            ${field(`data-custom-var="${esc(k)}"`, { label: k, value: v, disabled })}
            ${apply(`data-custom-var-apply="${esc(k)}"`)}
          </div>
        </div>`,
      )
      .join("");
    const telemetryBody = selects("telemetry");
    const meshBody = selects("mesh");
    const meshSection = [
      meshBody && section("Mesh", meshBody),
      autoAddBody && section("Auto-add contacts", autoAddBody),
      telemetryBody && section("Who may read telemetry", telemetryBody),
      varsBody && section("Board and sensor settings", varsBody),
    ]
      .filter(Boolean)
      .join("");

    // ── Traffic budget (only under the Governed traffic policy) ───────────────
    const budget = this._companionSensor("rate_limiter_tokens")?.attributes || {};
    const lanes = [
      ["Messages", "messages"],
      ["Direct requests", "direct"],
      ["Flood requests", "flood"],
    ].filter(([, k]) => typeof budget[`${k}_credits`] === "number");
    const budgetSection = lanes.length
      ? `
      <div class="device-section">
        <div class="device-section-hdr">
          <span class="device-section-title">Mesh traffic budget</span>
        </div>
        <div class="device-info-grid">${lanes
          .map(([label, k]) => {
            const next = Date.parse(budget[`${k}_next_eligible`] || "");
            return `<div class="kv"><div class="k">${label}</div><div class="v">${esc(Math.floor(budget[`${k}_credits`] * 100) / 100)} / ${esc(budget[`${k}_capacity`] ?? "?")}${next > Date.now() ? ` · next credit at ${esc(formatTime(next))}` : ""}</div></div>`;
          })
          .join("")}</div>
        <div class="help">Credits left under the Governed traffic policy. Sending a message or a mesh command uses them.</div>
      </div>`
      : "";

    // ── Actions section ──────────────────────────────────────────────────────
    const actionsSection = `
      <div class="device-section">
        <div class="device-section-hdr">
          <span class="device-section-title">Actions</span>
        </div>
        <div class="form-row-actions">
          ${button("Sync device time", 'id="time-sync-btn"', { disabled })}
          ${button("Reboot companion", 'id="device-reboot-btn"', { kind: "danger", disabled })}
          <div class="help" id="time-sync-status"></div>
        </div>
      </div>`;

    return `<div class="form device-pane">
      ${loading ? `<div class="device-loading">Loading device settings…</div>` : ""}
      ${this._isAdmin ? "" : `<div class="help">Only a Home Assistant administrator can read all settings or change them.</div>`}
      ${infoSection}${radioSection}${locationSection}${meshSection}${budgetSection}${actionsSection}
    </div>`;
  }

  _renderAboutPane() {
    const dev = this._devicePrefix || "(none detected)";
    const chCount = this._discoveredChannels.length;
    const dmCount = this._discoveredContacts.length;
    const nodeCount = this._discoveredNodes.length;
    return `
      <div class="form">
        <div class="help">
          MeshCore Chat Card — companion UI for the
          <a href="https://meshcore-dev.github.io/meshcore-ha/" target="_blank" style="color:var(--accent)">meshcore-ha</a>
          Home Assistant integration.
        </div>
        ${[
          ["Detected device prefix", esc(dev)],
          ["Discovered channels", chCount],
          ["Discovered DM contacts", dmCount],
          ["Discovered nodes", nodeCount],
          [
            "Settings storage",
            `<span style="word-break:break-all">${esc(this._settingsKey())}</span>`,
          ],
        ]
          .map(
            ([k, v]) =>
              `<div class="kv"><div class="k" style="color:var(--text3);min-width:160px">${k}</div><div class="v" style="color:var(--text)">${v}</div></div>`,
          )
          .join("")}
      </div>`;
  }

  _captureFormDraft(root) {
    if (!this._draftSettings) return;
    const general = root.querySelector('[data-form="general"]');
    if (general) {
      const get = (name) => general.querySelector(`[name="${name}"]`);
      const getVal = (el) => (el ? el.value : undefined);
      const fields = [
        "node_name",
        "device_prefix",
        "entry_id",
        "default_pane",
        "height",
        "max_message_bytes",
      ];
      for (const f of fields) {
        const el = get(f);
        const v = getVal(el);
        if (v !== undefined) this._draftSettings[f] = v;
      }
      const num = (n) => {
        const el = get(n);
        return el ? Number(el.value) : undefined;
      };
      const mm = num("max_messages");
      if (mm !== undefined) this._draftSettings.max_messages = mm;
      const hh = num("history_hours");
      if (hh !== undefined) this._draftSettings.history_hours = hh;
      const mr = num("max_repeaters");
      if (mr !== undefined) this._draftSettings.max_repeaters = mr;
      const cb = get("compact");
      if (cb)
        this._draftSettings.compact =
          "checked" in cb ? cb.checked : cb.value === "on";
      const sh = get("show_hops");
      if (sh)
        this._draftSettings.show_hops =
          "checked" in sh ? sh.checked : sh.value === "on";
      const lr = get("litescope_auto_resend");
      if (lr)
        this._draftSettings.litescope_auto_resend =
          "checked" in lr ? lr.checked : lr.value === "on";
      const ld = num("litescope_resend_delay");
      if (ld !== undefined) this._draftSettings.litescope_resend_delay = ld;
      const lm = num("litescope_max_resends");
      if (lm !== undefined) this._draftSettings.litescope_max_resends = lm;
      const lh = num("litescope_min_hops");
      if (lh !== undefined) this._draftSettings.litescope_min_hops = lh;
    }
    const chList = root.querySelector('[data-list="channels"]');
    if (chList) {
      const rows = chList.querySelectorAll(".item");
      this._draftChannels = Array.from(rows).map((r) => ({
        idx: r.querySelector('[name="idx"]')?.value,
        name: r.querySelector('[name="name"]')?.value,
        // Only for "Apply to device"; _commitSettings never stores it.
        key: r.querySelector('[name="key"]')?.value,
      }));
    }
    const ctList = root.querySelector('[data-list="contacts"]');
    if (ctList) {
      const rows = ctList.querySelectorAll(".item");
      this._draftContacts = Array.from(rows).map((r) => ({
        pubkey_prefix: r.querySelector('[name="pubkey_prefix"]')?.value,
        name: r.querySelector('[name="name"]')?.value,
      }));
    }
  }

  _wireFormHandlers(root) {
    // Live-capture every field edit so navigation buttons don't drop typed input.
    root
      .querySelectorAll(
        ".modal-body ha-selector",
      )
      .forEach((el) => {
        el.addEventListener("input", () => this._captureFormDraft(root));
        el.addEventListener("change", () => this._captureFormDraft(root));
      });
    // Channel/contact row removal
    root.querySelectorAll(".list-editor .remove").forEach((btn) => {
      btn.addEventListener("click", () => {
        this._captureFormDraft(root);
        const i = parseInt(btn.dataset.remove, 10);
        if (this._settingsTab === "channels" && this._draftChannels) {
          this._draftChannels.splice(i, 1);
        } else if (this._settingsTab === "contacts" && this._draftContacts) {
          this._draftContacts.splice(i, 1);
        }
        this._renderSettingsPanel();
      });
    });
    // Add-row buttons
    const addCh = root.querySelector('[data-action="add-channel-row"]');
    if (addCh)
      addCh.addEventListener("click", () => {
        this._captureFormDraft(root);
        const used = new Set(
          (this._draftChannels || [])
            .map((c) => parseInt(c.idx, 10))
            .filter((n) => !isNaN(n)),
        );
        let nextIdx = 0;
        while (used.has(nextIdx)) nextIdx++;
        this._draftChannels = [
          ...(this._draftChannels || []),
          { idx: nextIdx, name: "" },
        ];
        this._renderSettingsPanel();
      });
    const addCt = root.querySelector('[data-action="add-contact-row"]');
    if (addCt)
      addCt.addEventListener("click", () => {
        this._captureFormDraft(root);
        this._draftContacts = [
          ...(this._draftContacts || []),
          { pubkey_prefix: "", name: "" },
        ];
        this._renderSettingsPanel();
      });

    root.querySelectorAll('[data-action="show-channel-key"]').forEach((btn) => {
      btn.addEventListener("click", async () => {
        this._captureFormDraft(root);
        const idx = parseInt(btn.dataset.idx, 10);
        const name = this._serviceChannels?.find((c) => c.idx === idx)?.name;
        btn.disabled = true;
        try {
          const key = await this._readChannelKey(idx);
          this._applyStatus = {
            ok: 0,
            note: "Channel key",
            keys: [{ idx, name, key, note: "on the device" }],
          };
        } catch (err) {
          this._applyStatus = {
            ok: 0,
            fail: 1,
            errors: [`Could not read the key: ${err?.message || err}`],
          };
        }
        this._renderSettingsPanel();
      });
    });

    // Stale-entity cleanup actions (channels tab)
    root.querySelectorAll('[data-action="hide-orphan"]').forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.dataset.key;
        if (!key) return;
        // Hide via the same _hiddenChats mechanism the sidebar × uses, then
        // also drop the row from the channels draft so the editor reflects it.
        this._hideChat(key);
        if (this._draftChannels) {
          const idx = parseInt(key.split(":")[1], 10);
          this._draftChannels = this._draftChannels.filter(
            (r) => parseInt(r.idx, 10) !== idx,
          );
        }
        this._renderSettingsPanel();
      });
    });
    root.querySelectorAll('[data-action="delete-orphan"]').forEach((btn) => {
      btn.addEventListener("click", async () => {
        const entityId = btn.dataset.entity;
        const key = btn.dataset.key;
        if (!entityId) return;
        if (
          !confirm(
            `Permanently remove ${entityId} from Home Assistant?\n\nThis cannot be undone. The integration will recreate it only if a new message arrives on that channel.`,
          )
        )
          return;
        btn.disabled = true;
        const prevText = btn.textContent;
        btn.textContent = "Deleting…";
        try {
          await this._deleteEntity(entityId);
          // Also drop the row from the draft and any local state.
          if (this._draftChannels && key) {
            const idx = parseInt(key.split(":")[1], 10);
            this._draftChannels = this._draftChannels.filter(
              (r) => parseInt(r.idx, 10) !== idx,
            );
          }
          if (key) {
            delete this._messages[key];
            delete this._unread[key];
            this._historyLoaded.delete(key);
            // The entity removal will eventually update hass.states; force a
            // rediscovery now so the sidebar stops showing it.
            this._discoverFromHass();
          }
          this._renderSettingsPanel();
          this._renderSidebar();
        } catch (err) {
          this._toast(`Failed to delete ${entityId}: ${err?.message || err}`);
          btn.disabled = false;
          btn.textContent = prevText;
        }
      });
    });

    this._mountContactLists(root);
    root.querySelectorAll("[data-prune]").forEach((btn) => {
      const kind = btn.dataset.prune;
      this._updatePruneButton(kind);
      btn.addEventListener("click", () => this._pruneContacts(kind));
      root
        .querySelector(`[data-prune-days="${kind}"]`)
        ?.addEventListener("input", (e) => {
          this._pruneDays[kind] = e.target.value;
          this._updatePruneButton(kind);
        });
    });
    const refreshBtn = root.querySelector('[data-action="refresh-contacts"]');
    if (refreshBtn)
      refreshBtn.addEventListener("click", async () => {
        refreshBtn.disabled = true;
        const prev = refreshBtn.textContent;
        refreshBtn.textContent = "Refreshing…";
        await this._refreshContactsFromService();
        refreshBtn.disabled = false;
        refreshBtn.textContent = prev;
      });

    this._wireDeviceHandlers(root);
  }

  _wireDeviceHandlers(root) {
    if (this._settingsTab !== "device") return;

    const cmd = (c) => this._exec(c);

    const withBtn = async (btn, label, fn) => {
      if (!btn) return;
      btn.disabled = true;
      const prev = btn.textContent;
      btn.textContent = label;
      try {
        await fn();
      } catch (err) {
        this._toast(`✗ ${err?.message || err}`);
      }
      btn.disabled = false;
      btn.textContent = prev;
    };

    // Refresh
    const refreshBtn = root.querySelector("#device-refresh-btn");
    if (refreshBtn)
      refreshBtn.addEventListener("click", () => this._fetchDeviceSettings());

    // Device name
    root.querySelector("#device-name-apply")?.addEventListener("click", () =>
      withBtn(
        root.querySelector("#device-name-apply"),
        "Applying…",
        async () => {
          const val = root.querySelector("#device-name-input")?.value?.trim();
          if (!val) return;
          if (utf8Bytes(val) > MC_MAX_NAME_BYTES)
            throw new Error(`Name is longer than ${MC_MAX_NAME_BYTES} bytes`);
          await cmd(`set_name ${quoteArg(val)}`);
          this._deviceSettings.deviceName = val;
          this._toast(`✓ Name set to "${val}"`);
        },
      ),
    );

    // Public key — click to copy full key
    root.querySelector(".device-pubkey")?.addEventListener("click", () => {
      const pk = this._deviceSettings.publicKey;
      if (pk)
        navigator.clipboard
          .writeText(pk)
          .then(() => this._toast("✓ Public key copied"))
          .catch(() => {});
    });

    // Radio freq/bw/sf/cr
    root.querySelector("#radio-apply")?.addEventListener("click", () =>
      withBtn(root.querySelector("#radio-apply"), "Applying…", async () => {
        const freq = root.querySelector("#radio-freq")?.value;
        const bw = root.querySelector("#radio-bw")?.value;
        const sf = root.querySelector("#radio-sf")?.value;
        const cr = root.querySelector("#radio-cr")?.value;
        if (!freq || !bw || !sf || !cr) {
          this._toast("Fill all 4 radio fields");
          return;
        }
        // Without the repeat argument the firmware turns repeating off.
        const repeat = root.querySelector("#radio-repeat")?.value;
        if (repeat === "") {
          this._toast("Choose whether to repeat");
          return;
        }
        await cmd(
          `set_radio ${freq} ${bw} ${sf} ${cr}${repeat != null ? ` ${repeat}` : ""}`,
        );
        if (repeat != null) this._deviceSettings.repeat = repeat === "1";
        Object.assign(this._deviceSettings, {
          radioFreq: parseFloat(freq),
          radioBw: parseFloat(bw),
          radioSf: parseInt(sf),
          radioCr: parseInt(cr),
        });
        this._toast("✓ Radio settings applied");
      }),
    );

    // TX power
    root.querySelector("#tx-power-apply")?.addEventListener("click", () =>
      withBtn(root.querySelector("#tx-power-apply"), "Applying…", async () => {
        const val = root.querySelector("#tx-power")?.value;
        if (val == null) return;
        await cmd(`set_tx_power ${val}`);
        this._deviceSettings.txPower = parseInt(val);
        this._toast(`✓ TX power set to ${val} dBm`);
      }),
    );

    // Duty cycle / RX delay; the library takes both in thousandths
    root.querySelector("#tuning-apply")?.addEventListener("click", () =>
      withBtn(root.querySelector("#tuning-apply"), "Applying…", async () => {
        const duty = parseFloat(root.querySelector("#tuning-duty")?.value);
        const delay = parseFloat(root.querySelector("#tuning-rxdelay")?.value);
        if (!(duty >= 1 && duty <= 100))
          throw new Error("Duty cycle must be 1–100 %");
        if (!(delay >= 0 && delay <= 20))
          throw new Error("RX delay must be 0–20");
        const af = Math.round(100000 / duty) - 1000;
        const rx = Math.round(delay * 1000);
        await cmd(`set_tuning ${rx} ${af}`);
        this._deviceSettings.airtimeFactor = af;
        this._deviceSettings.rxDelay = rx;
        this._toast("✓ Duty cycle and RX delay applied");
      }),
    );

    // Settings from DEVICE_SELECTS
    root.querySelectorAll("[data-dev-apply]").forEach((btn) =>
      btn.addEventListener("click", () =>
        withBtn(btn, "Applying…", async () => {
          const d = DEVICE_SELECTS.find((x) => x.key === btn.dataset.devApply);
          const raw = root.querySelector(`[data-dev-select="${d.key}"]`).value;
          if (raw === "") throw new Error("Choose a value");
          if (d.cli) await this._execCli(`set ${d.cli} ${raw}`);
          else await cmd(`${d.command} ${raw}`);
          this._deviceSettings[d.key] = d.cli ? raw : Number(raw);
          this._toast(`✓ ${d.label} applied`);
        }),
      ),
    );

    // Auto-add contacts
    root.querySelector("#autoadd-apply")?.addEventListener("click", () =>
      withBtn(root.querySelector("#autoadd-apply"), "Applying…", async () => {
        let flags = this._deviceSettings.autoAdd;
        root.querySelectorAll("[data-autoadd-bit]").forEach((box) => {
          const bit = Number(box.dataset.autoaddBit);
          flags = box.checked ? flags | bit : flags & ~bit;
        });
        const hopsEl = root.querySelector("#autoadd-hops");
        const hops = hopsEl ? Number(hopsEl.value) : null;
        if (hops != null && !(Number.isInteger(hops) && hops >= 0 && hops <= 64))
          throw new Error("Hop limit must be 0–64");
        // Call syntax: meshcore-ha passes a second plain argument as text,
        // which the library rejects.
        await cmd(
          `set_autoadd_config(${flags}${hops != null ? `, ${hops}` : ""})`,
        );
        this._deviceSettings.autoAdd = flags;
        if (hops != null) this._deviceSettings.autoAddHops = hops;
        this._toast("✓ Auto-add settings applied");
      }),
    );

    // Board and sensor settings
    root.querySelectorAll("[data-custom-var-apply]").forEach((btn, i) =>
      btn.addEventListener("click", () =>
        withBtn(btn, "Applying…", async () => {
          const key = btn.dataset.customVarApply;
          const val = root.querySelectorAll("[data-custom-var]")[i].value.trim();
          if (!val) throw new Error("Enter a value");
          await cmd(`set_custom_var ${quoteArg(key)} ${quoteArg(val)}`);
          this._deviceSettings.customVars[key] = val;
          this._toast(`✓ ${key} applied`);
        }),
      ),
    );

    // Reboot
    const rebootBtn = root.querySelector("#device-reboot-btn");
    rebootBtn?.addEventListener("click", () => {
      if (
        !confirm(
          "Reboot the companion? Home Assistant loses the connection until it is back.",
        )
      )
        return;
      withBtn(rebootBtn, "Rebooting…", async () => {
        await cmd("reboot");
        this._toast("↻ Companion is rebooting");
      });
    });

    // Location
    root.querySelector("#loc-apply")?.addEventListener("click", () =>
      withBtn(root.querySelector("#loc-apply"), "Applying…", async () => {
        const lat = root.querySelector("#loc-lat")?.value;
        const lon = root.querySelector("#loc-lon")?.value;
        if (lat == null || lon == null) {
          this._toast("Enter both lat and lon");
          return;
        }
        await cmd(`set_coords ${lat} ${lon}`);
        this._deviceSettings.lat = parseFloat(lat);
        this._deviceSettings.lon = parseFloat(lon);
        this._toast("✓ Location updated");
      }),
    );

    // Time sync
    const timeSyncBtn = root.querySelector("#time-sync-btn");
    const timeSyncStatus = root.querySelector("#time-sync-status");
    timeSyncBtn?.addEventListener("click", () =>
      withBtn(timeSyncBtn, "Syncing…", async () => {
        if (timeSyncStatus) timeSyncStatus.textContent = "";
        const ts = Math.floor(Date.now() / 1000);
        try {
          await cmd(`set_time ${ts}`);
        } catch (err) {
          // The firmware refuses to set its clock back.
          const secs = Number((await cmd("get_time").catch(() => null))?.time);
          if (secs > ts + 5)
            throw new Error(
              `The device clock is ahead (${new Date(secs * 1000).toLocaleString()}) and cannot be set back. Disconnect its power, including any battery, then connect it again.`,
            );
          throw err;
        }
        if (timeSyncStatus) {
          timeSyncStatus.textContent = "✓ Synced";
          timeSyncStatus.style.color = "var(--success-color, #4ade80)";
        }
        this._toast("⏱ Device time synced");
      }),
    );
  }

  async _deleteEntity(entityId) {
    if (!this._hass || !entityId) throw new Error("not connected");
    return this._hass.connection.sendMessagePromise({
      type: "config/entity_registry/remove",
      entity_id: entityId,
    });
  }

  getCardSize() {
    return 7;
  }

  static getConfigElement() {
    return document.createElement("meshcore-chat-card-editor");
  }

  static getStubConfig() {
    return {
      node_name: "MyNode",
    };
  }
}

// The file can be loaded twice (e.g. a leftover dashboard resource from an
// older install next to the integration's copy), so every registration is
// guarded.
if (!customElements.get("meshcore-chat-card"))
  customElements.define("meshcore-chat-card", MeshcoreChatCard);

/* ==================================================================== *
 *  Sidebar panel — the same UI as a full-page Home Assistant panel     *
 *                                                                      *
 *  Registered by the meshcore_cards integration, one panel per config  *
 *  entry, with config = { entry_id: <companion's config entry> }.      *
 *                                                                      *
 *  Home Assistant hands the element `hass`, `narrow`, `route` and      *
 *  `panel`; every view is a URL under /<url_path> (see _routeToPath).  *
 * ==================================================================== */
class MeshcorePanel extends MeshcoreChatCard {
  constructor() {
    super();
    this._routeBase = "";
    this._haNarrow = false;
    this._haRoute = null;
    this._panelInfo = null;
    this._nextHass = null;
    this._flushQueued = false;
  }

  connectedCallback() {
    super.connectedCallback();
    this.classList.add("panel");
  }

  // HA sets hass / narrow / route / panel one after another in no guaranteed
  // order, so the first setup waits a microtask until all of them are in.
  set hass(hass) {
    if (this._hass) {
      super.hass = hass;
      const menu = this.shadowRoot.querySelector("ha-menu-button");
      if (menu) menu.hass = hass;
      return;
    }
    this._nextHass = hass;
    this._queueFlush();
  }
  get hass() {
    return this._hass;
  }

  set panel(panel) {
    this._panelInfo = panel;
    this._queueFlush();
  }

  set route(route) {
    this._haRoute = route;
    this._queueFlush();
  }

  set narrow(narrow) {
    this._haNarrow = !!narrow;
    if (this.shadowRoot.firstChild) this._mountNavButtons();
  }

  _queueFlush() {
    if (this._flushQueued) return;
    this._flushQueued = true;
    queueMicrotask(() => {
      this._flushQueued = false;
      this._flush();
    });
  }

  _flush() {
    const info = this._panelInfo;
    const route = this._haRoute;
    this._routeBase =
      route?.prefix ?? (info?.url_path ? `/${info.url_path}` : "");
    const parsed = this._parsePath(route?.path);

    if (!this._hass) {
      if (!this._nextHass) return;
      this.setConfig(info?.config || {});
      this._pendingRoute = parsed || { pane: this._config.default_pane };
      super.hass = this._nextHass;
      this._nextHass = null;
      // Bare /<url_path> (or an unknown path): settle on the canonical URL.
      if (!parsed) this._navigate({ pane: this._pane }, { replace: true });
      return;
    }
    if (!parsed) {
      this._navigate({ pane: this._config.default_pane }, { replace: true });
    } else if (this._routeToPath(parsed) !== this._currentPath) {
      // Browser back/forward or an external link; our own navigations have
      // already been applied and compare equal here.
      this._applyRoute(parsed);
    }
  }

  _renderTopBar(unread) {
    const p = this._pane;
    const base = this._routeBase;
    const tab = (pane, label, icon, badge) => {
      const href =
        base + this._routeToPath({ pane, tab: this._settingsTab });
      return `<a class="app-tab${p === pane ? " active" : ""}" href="${esc(href)}" data-pane="${pane}">
          <ha-icon icon="${icon}"></ha-icon><span>${label}</span>${badge ? `<span class="tab-badge">${badge}</span>` : ""}
        </a>`;
    };
    return `<div class="app-bar">
        <div class="app-nav" id="app-nav"></div>
        <div class="app-title">${esc(this._panelInfo?.title || "MeshCore")}</div>
        <nav class="app-tabs">
          ${tab("chats", "Chat", "mdi:forum", unread)}
          ${tab("nodes", "Nodes", "mdi:access-point", this._discoveredNodes.length)}
          ${tab("console", "Console", "mdi:console")}
          ${tab("settings", "Settings", "mdi:cog")}
        </nav>
      </div>`;
  }

  _wireTopBar() {
    this._mountNavButtons();
    this.shadowRoot.querySelector(".app-tabs").addEventListener("click", (e) => {
      const a = e.target.closest(".app-tab");
      // Leave modified clicks to the browser (open in new tab, etc.).
      if (!a || e.button || e.metaKey || e.ctrlKey || e.shiftKey) return;
      e.preventDefault();
      // Tapping the current tab from a narrow detail view returns to its list.
      this._navigate({ pane: a.dataset.pane, tab: this._settingsTab });
    });
  }

  // Menu button (HA's own when it is loaded, so the notification dot and the
  // docked-sidebar rules match) and the sub-page back arrow.
  _mountNavButtons() {
    const nav = this.shadowRoot.getElementById("app-nav");
    if (!nav) return;
    nav.innerHTML = iconButton(
      "mdi:arrow-left",
      "Back",
      'class="app-back"',
    );
    nav
      .querySelector(".app-back")
      .addEventListener("click", () => this._goBack());

    let menu;
    if (customElements.get("ha-menu-button")) {
      menu = document.createElement("ha-menu-button");
      menu.hass = this._hass;
      menu.narrow = this._haNarrow;
    } else {
      // Not loaded yet when the panel is the first page opened.
      const tpl = document.createElement("template");
      tpl.innerHTML = iconButton("mdi:menu", "Sidebar");
      menu = tpl.content.firstChild;
      menu.hidden =
        !this._haNarrow && this._hass?.dockedSidebar !== "always_hidden";
      menu.addEventListener("click", () =>
        this.dispatchEvent(
          new CustomEvent("hass-toggle-menu", { bubbles: true, composed: true }),
        ),
      );
      if (!this._menuUpgradeQueued) {
        this._menuUpgradeQueued = true;
        customElements
          .whenDefined("ha-menu-button")
          .then(() => this._mountNavButtons());
      }
    }
    menu.classList.add("app-menu");
    nav.prepend(menu);
  }
}

if (!customElements.get("meshcore-panel"))
  customElements.define("meshcore-panel", MeshcorePanel);

/* ==================================================================== *
 *  Visual editor for the Lovelace UI editor (getConfigElement target)  *
 * ==================================================================== */

class MeshcoreChatCardEditor extends NativeCardEditor {
  labels = {
    device_prefix: "Device pubkey prefix",
    entry_id: "MeshCore device",
    default_pane: "Default tab",
    history_hours: "History",
    max_messages: "Max messages per chat",
    max_message_bytes: "Max message bytes",
    height: "Card height",
    compact: "Compact row spacing",
    channels: "Channel names",
    contacts: "Pinned contacts",
  };
  helpers = {
    device_prefix: "First 6 hex characters. Auto-detected when empty.",
    entry_id: "Only needed with more than one MeshCore device.",
    max_message_bytes:
      "auto, or a number of UTF-8 bytes. Auto is 160, minus your node name and 2 for channel messages.",
    height: "Pixels or any CSS length, e.g. 800 or 80vh. Empty is 600px.",
    channels:
      "Overrides the names of discovered channels. To create a channel on the device, use Settings → Channels in the card.",
    contacts: "Shows a contact in the chat list under a name of your choice.",
  };

  schema() {
    const box = (min, max, unit) => ({
      number: { min, max, mode: "box", unit_of_measurement: unit },
    });
    return [
      {
        name: "",
        type: "grid",
        schema: [
          { name: "device_prefix", selector: { text: {} } },
          {
            name: "entry_id",
            selector: { config_entry: { integration: "meshcore" } },
          },
          {
            name: "default_pane",
            selector: {
              select: {
                mode: "dropdown",
                options: [
                  { value: "chats", label: "Chats" },
                  { value: "nodes", label: "Nodes" },
                ],
              },
            },
          },
          { name: "history_hours", selector: box(1, 720, "h") },
          { name: "max_messages", selector: box(20, 2000) },
          { name: "max_message_bytes", selector: { text: {} } },
        ],
      },
      { name: "height", selector: { text: {} } },
      { name: "compact", selector: { boolean: {} } },
      {
        name: "channels",
        selector: {
          object: {
            multiple: true,
            label_field: "name",
            description_field: "idx",
            fields: {
              idx: { label: "Index", required: true, selector: box(0, 255) },
              name: { label: "Name", required: true, selector: { text: {} } },
            },
          },
        },
      },
      {
        name: "contacts",
        selector: {
          object: {
            multiple: true,
            label_field: "name",
            description_field: "pubkey_prefix",
            fields: {
              pubkey_prefix: {
                label: "Public key prefix",
                required: true,
                selector: { text: {} },
              },
              name: {
                label: "Display name",
                required: true,
                selector: { text: {} },
              },
            },
          },
        },
      },
    ];
  }

  toForm(c) {
    return {
      device_prefix: c.device_prefix || "",
      entry_id: c.entry_id || "",
      max_messages: Number(c.max_messages) || 200,
      history_hours: Number(c.history_hours) || 24,
      default_pane: c.default_pane === "nodes" ? "nodes" : "chats",
      compact: !!c.compact,
      height: String(c.height ?? ""),
      max_message_bytes: String(parseMaxMessageBytes(c.max_message_bytes)),
      channels: Array.isArray(c.channels) ? c.channels : [],
      contacts: Array.isArray(c.contacts) ? c.contacts : [],
    };
  }

  toConfig(d, out) {
    out.type ||= "custom:meshcore-chat-card";
    // Defaults and empty values are left out to keep the YAML short.
    const set = (key, value, keep) => {
      if (keep) out[key] = value;
      else delete out[key];
    };
    const str = (v) => String(v ?? "").trim();
    const prefix = str(d.device_prefix).toLowerCase();
    set("device_prefix", prefix, prefix);
    set("entry_id", d.entry_id, d.entry_id);
    set("default_pane", "nodes", d.default_pane === "nodes");
    set("compact", true, d.compact);
    set("height", str(d.height), str(d.height));
    const max = Number(d.max_messages) || 200;
    set("max_messages", max, max !== 200);
    const hours = Number(d.history_hours) || 24;
    set("history_hours", hours, hours !== 24);
    const bytes = parseMaxMessageBytes(d.max_message_bytes);
    set("max_message_bytes", bytes, bytes !== "auto");
    const channels = (Array.isArray(d.channels) ? d.channels : [])
      .map((c) => ({ idx: parseInt(c?.idx, 10), name: str(c?.name) }))
      .filter((c) => c.idx >= 0 && c.name);
    set("channels", channels, channels.length);
    const contacts = (Array.isArray(d.contacts) ? d.contacts : [])
      .map((c) => ({
        pubkey_prefix: str(c?.pubkey_prefix).toLowerCase(),
        name: str(c?.name),
      }))
      .filter((c) => c.pubkey_prefix.length >= 6 && c.name);
    set("contacts", contacts, contacts.length);
    return out;
  }
}

if (!customElements.get("meshcore-chat-card-editor"))
  customElements.define("meshcore-chat-card-editor", MeshcoreChatCardEditor);

// Register with HACS/Lovelace
window.customCards = window.customCards || [];
if (!window.customCards.some((c) => c.type === "meshcore-chat-card"))
  window.customCards.push({
    type: "meshcore-chat-card",
    name: "MeshCore Chat",
    description: "Chat & node browser for MeshCore mesh radio networks",
    preview: false,
    version: CHAT_CARD_VERSION,
    documentationURL: "https://github.com/RikoDEV/ha-meshcore-cards",
  });
