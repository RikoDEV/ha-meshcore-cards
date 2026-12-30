import assert from "node:assert/strict";
import test from "node:test";

// Keep browser storage across panel instances, like a page reload.
const storage = new Map();
const elements = new Map([["home-assistant", class {}]]);
globalThis.localStorage = {
  getItem: (key) => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value),
};
globalThis.window = {};
globalThis.customElements = {
  get: (name) => elements.get(name),
  define: (name, type) => elements.set(name, type),
};
globalThis.HTMLElement = class {
  attachShadow() {}
  classList = { add() {}, remove() {} };
  style = { setProperty() {}, removeProperty() {} };
};

await import("../custom_components/meshcore_cards/www/meshcore-chat-card.js");
const Panel = elements.get("meshcore-panel");
const pin = { pubkey_prefix: "112233445566", name: "Hiking buddy" };

function openPanel(prefix, mode) {
  const panel = new Panel();
  // Exercise real settings and sidebar discovery without HA services or a DOM.
  panel._resolveEntryId = panel._backfillHistory = panel._loadHistoryForActive =
    () => {};
  panel.setConfig(mode === "configured" ? { device_prefix: prefix } : {});
  panel._hass = { states: {} };
  if (mode === "delayed") panel._discoverFromHass();
  panel._hass.states[`binary_sensor.meshcore_${prefix}_ch_0_messages`] = {
    state: "off",
    attributes: { friendly_name: "Public Messages" },
  };
  panel._discoverFromHass();
  return panel;
}

for (const mode of ["configured", "auto", "delayed"]) {
  test(`restore sidebar pins after reload (${mode} device prefix)`, () => {
    storage.clear();
    const panel = openPanel("abcdef", mode);
    panel._settings.contacts = [pin];
    panel._saveSettings();

    const restored = openPanel("abcdef", mode);
    assert.deepEqual(restored._discoveredContacts, [pin]);
    assert.deepEqual(restored._settings.contacts, [pin]);
    assert.deepEqual(openPanel("123456", mode)._discoveredContacts, []);

    restored._settings.contacts = [];
    restored._saveSettings();
    assert.deepEqual(openPanel("abcdef", mode)._discoveredContacts, []);
  });
}
