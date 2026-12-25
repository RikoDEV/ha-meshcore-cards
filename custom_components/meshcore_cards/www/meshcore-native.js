/**
 * Home Assistant's own UI elements for the MeshCore cards.
 *
 * The cards build their DOM from HTML strings, but HA's elements take objects
 * as properties. So field() writes a placeholder and hydrate() sets the
 * properties once the string is in the DOM. Fields then behave like a normal
 * <input>: read `.value` / `.checked`, listen for "input" / "change".
 *
 * Only elements that exist in every supported HA version are used. The text
 * field element was renamed along the way, so fields go through <ha-selector>,
 * which picks the right one.
 */

const esc = (s) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

let loading = null;

// HA loads its form and tab elements on demand. Opening the editor of a
// built-in card (without showing it) pulls them in. Elements already on the
// page upgrade by themselves; resolves to true if the tabs need a re-render.
export function loadNative() {
  return (loading ??= (async () => {
    const before = tabTags()[0];
    const ready = () =>
      customElements.get("ha-selector") &&
      customElements.get("ha-form") &&
      customElements.get(tabTags()[0]);
    if (!ready() && window.loadCardHelpers) {
      try {
        const helpers = await window.loadCardHelpers();
        for (const [type, config] of [
          ["button", {}],
          ["vertical-stack", { cards: [] }],
        ]) {
          helpers.createCardElement({ type, ...config });
          const tag = `hui-${type}-card`;
          await Promise.race([
            customElements.whenDefined(tag),
            new Promise((r) => setTimeout(r, 10000)),
          ]);
          await customElements.get(tag)?.getConfigElement?.();
        }
      } catch (err) {
        console.warn("meshcore-cards: could not load HA form elements", err);
      }
    }
    return tabTags()[0] !== before;
  })());
}

// <ha-tab-group> replaced <sl-tab-group> in HA 2025.
const tabTags = () =>
  !customElements.get("ha-tab-group") && customElements.get("sl-tab-group")
    ? ["sl-tab-group", "sl-tab"]
    : ["ha-tab-group", "ha-tab-group-tab"];

// items: [{ id, label, badge }]
export function tabs(items, active, cls = "") {
  const [group, tab] = tabTags();
  return `<${group} class="native-tabs ${cls}">${items
    .map(
      (t) =>
        `<${tab} slot="nav" panel="${esc(t.id)}" data-tab="${esc(t.id)}"${t.id === active ? " active" : ""}>${esc(t.label)}${t.badge ? `<span class="tab-badge">${esc(t.badge)}</span>` : ""}</${tab}>`,
    )
    .join("")}</${group}>`;
}

export function onTab(root, cb) {
  const el = root.querySelector(".native-tabs");
  if (!el) return;
  el.addEventListener("click", (e) => {
    const id = e.target.closest("[data-tab]")?.dataset.tab;
    if (id) cb(id);
  });
  // Keyboard navigation inside the tab bar fires no click.
  for (const ev of ["wa-tab-show", "sl-tab-show"])
    el.addEventListener(ev, (e) => cb(e.detail.name));
}

// kind: primary | normal | plain | danger | warning
export function button(label, attrs = "", { kind = "normal", size = "s", disabled } = {}) {
  const look = {
    primary: `appearance="accent" raised`,
    normal: `appearance="filled"`,
    plain: `appearance="plain"`,
    danger: `appearance="plain" variant="danger" destructive`,
    warning: `appearance="plain" variant="warning"`,
  }[kind];
  return `<ha-button size="${size}" ${look} ${attrs}${disabled ? " disabled" : ""}>${esc(label)}</ha-button>`;
}

export function iconButton(icon, label, attrs = "") {
  return `<ha-icon-button label="${esc(label)}" ${attrs}><ha-icon icon="${icon}"></ha-icon></ha-icon-button>`;
}

export const alertBox = (type, html, attrs = "") =>
  `<ha-alert alert-type="${type}" ${attrs}>${html}</ha-alert>`;

/**
 * type: text | password | search | number | boolean | select
 * options (select): [[value, label], …] or [value, …]; values become strings.
 */
export function field(attrs, { type = "text", options, min, max, unit, ...o }) {
  const selector = {
    number: {
      number: { min, max, mode: "box", step: "any", unit_of_measurement: unit },
    },
    boolean: { boolean: {} },
    select: {
      select: {
        mode: "dropdown",
        options: (options || []).map((x) => {
          const [value, label] = Array.isArray(x) ? x : [x, x];
          return { value: String(value), label: String(label) };
        }),
      },
    },
  }[type] || { text: { type } };
  const spec = { ...o, type, selector };
  return `<ha-selector ${attrs} data-field="${esc(JSON.stringify(spec))}"></ha-selector>`;
}

const normalise = (type, v) => {
  if (type === "boolean") return !!v;
  if (type === "number") {
    const n = v === "" || v == null ? NaN : Number(v);
    return Number.isNaN(n) ? undefined : n;
  }
  return v == null ? "" : String(v);
};

export function setField(el, value) {
  if (!el) return;
  el.value = normalise(el._fieldType, value);
  if (el._fieldType === "boolean") el.checked = el.value;
}

export function hydrate(root, hass) {
  root.querySelectorAll("ha-selector[data-field]").forEach((el) => {
    if (el._fieldType) return;
    const { type, value, disabled, ...props } = JSON.parse(el.dataset.field);
    el._fieldType = type;
    Object.assign(el, props, { hass, required: false, disabled: !!disabled });
    setField(el, value);
    el.addEventListener("value-changed", (ev) => {
      ev.stopPropagation();
      setField(el, ev.detail.value);
      el.dispatchEvent(new Event("input"));
      el.dispatchEvent(new Event("change"));
    });
  });
}

// HA's own snackbar.
export function notify(el, message) {
  el.dispatchEvent(
    new CustomEvent("hass-notification", {
      detail: { message },
      bubbles: true,
      composed: true,
    }),
  );
}

// Card editor built on HA's form. Subclasses give the schema, the texts and
// the two conversions between card config and form data.
export class NativeCardEditor extends HTMLElement {
  setConfig(config) {
    this._config = config || {};
    // Our own edits come back through here; keep what is being typed.
    if (!this._emitting) this._data = this.toForm(this._config);
    this._update();
  }

  set hass(hass) {
    this._hass = hass;
    this._update();
  }

  connectedCallback() {
    loadNative();
    this._update();
  }

  _update() {
    if (!this._config || !this._hass) return;
    if (!this._form) {
      this._form = document.createElement("ha-form");
      this._form.computeLabel = (s) => this.labels[s.name] ?? s.title ?? s.name;
      this._form.computeHelper = (s) => this.helpers[s.name];
      this._form.addEventListener("value-changed", (ev) => {
        ev.stopPropagation();
        this._data = ev.detail.value;
        this._form.data = this._data;
        this._emitting = true;
        this.dispatchEvent(
          new CustomEvent("config-changed", {
            // Unmanaged keys (type, view_layout, visibility, …) are kept.
            detail: { config: this.toConfig(this._data, { ...this._config }) },
            bubbles: true,
            composed: true,
          }),
        );
        this._emitting = false;
      });
      this.append(this._form);
    }
    const schema = this.schema();
    const key = JSON.stringify(schema);
    if (key !== this._schemaKey) {
      this._schemaKey = key;
      this._form.schema = schema;
    }
    this._form.hass = this._hass;
    this._form.data = this._data;
  }
}

// Shared by both cards.
export const NATIVE_STYLE = `
  [hidden] { display: none !important; }
  .native-tabs { --track-width: 1px; flex-shrink: 0; }
  .tab-badge {
    margin-inline-start: 6px; padding: 0 6px; border-radius: 9px;
    background: var(--primary-color); color: var(--text-primary-color);
    font-size: var(--ha-font-size-s, 12px); line-height: 18px;
  }
  ha-selector { display: block; min-width: 0; }
  ha-button { flex-shrink: 0; }
`;

const COPY_ICON = `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`;

const BADGES = { pending: "…", ok: "✓ ok", err: "✗ err" };

// entries: [{ cmd, status: pending|ok|err, ts, output, error, note }].
// An entry without `cmd` is a message nobody asked for here.
export function renderConsoleEntries(el, entries) {
  el.innerHTML = entries
    .map((e, i) => {
      const time = new Date(e.ts).toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      });
      const note = e.note ? `<div class="console-note">${esc(e.note)}</div>` : "";
      const result = e.error
        ? `<div class="console-error-text">${esc(e.error)}</div>`
        : e.output
          ? `<div class="console-output">${esc(e.output)}</div>`
          : "";
      return `<div class="console-entry ${e.status}">
        <div class="console-entry-row">
          <span class="console-prompt">${e.cmd ? "&gt;" : "&lt;"}</span>
          <span class="console-cmd">${esc(e.cmd || "message")}</span>
          <span class="console-ts">${esc(time)}</span>
          <span class="console-badge ${e.status}">${BADGES[e.status]}</span>
          <button class="console-copy-btn" data-idx="${i}" title="Copy" aria-label="Copy">${COPY_ICON}</button>
        </div>
        ${note}${result}
      </div>`;
    })
    .join("");
  el.querySelectorAll(".console-copy-btn").forEach((btn) =>
    btn.addEventListener("click", () => {
      const e = entries[Number(btn.dataset.idx)];
      const text = [e?.cmd, e?.output].filter(Boolean).join("\n");
      navigator.clipboard?.writeText(text).catch(() => {});
    }),
  );
}

// cmds: [{ sig, desc }], where sig marks arguments as <required> or [optional].
export function commandList(title, cmds) {
  return `<div class="cmd-list">
    <div class="cmd-list-title">${esc(title)}</div>
    ${cmds
      .map(
        (c) => `<div class="cmd-item" data-sig="${esc(c.sig)}">
        <div class="cmd-sig">${esc(c.sig)}</div>
        <div class="cmd-desc">${esc(c.desc)}</div>
      </div>`,
      )
      .join("")}
  </div>`;
}

// Calls back with the command, its arguments left for the user to fill in.
export function onCommandPick(root, cb) {
  root.querySelectorAll(".cmd-item").forEach((item) =>
    item.addEventListener("click", () =>
      cb(item.dataset.sig.replace(/<[^>]+>|\[[^\]]+\]/g, "").replace(/\s+$/, " ")),
    ),
  );
}

// Uses the cards' own --bg / --text variables.
export const CONSOLE_STYLE = `
  /* ── Console ── */
  .console-log {
    flex: 1;
    overflow-y: auto;
    padding: 10px 14px;
    display: flex;
    flex-direction: column;
    gap: 6px;
    font-family: var(--ha-font-family-code, monospace);
    font-size: var(--ha-font-size-s, 12px);
    scrollbar-width: thin;
    scrollbar-color: var(--border) transparent;
  }
  .console-empty {
    color: var(--text3);
    font-size: var(--ha-font-size-s, 12px);
    text-align: center;
    margin: auto;
    padding: 24px;
    line-height: 1.8;
  }
  .console-entry {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 6px 10px;
    border-radius: 7px;
    background: var(--bg2);
    border: 1px solid var(--border);
    word-break: break-all;
  }
  .console-entry.ok  { border-color: color-mix(in srgb, var(--success-color) 22%, transparent); }
  .console-entry.err { border-color: color-mix(in srgb, var(--error-color) 30%, transparent); }
  .console-entry-row {
    display: flex;
    align-items: center;
    gap: 7px;
  }
  .console-copy-btn {
    margin-left: auto;
    background: none;
    border: none;
    padding: 2px 4px;
    color: var(--text3);
    cursor: pointer;
    border-radius: 4px;
    line-height: 1;
    opacity: 0;
    transition: opacity 0.15s, color 0.15s;
  }
  .console-entry:hover .console-copy-btn, .console-copy-btn:focus-visible { opacity: 1; }
  @media (hover: none) { .console-copy-btn { opacity: 1; } }
  .console-copy-btn:hover { color: var(--success-color); }
  .console-prompt { color: var(--accent); flex-shrink: 0; }
  .console-cmd    { color: var(--text); flex: 1; }
  .console-ts     { color: var(--text3); font-size: var(--ha-font-size-s, 12px); flex-shrink: 0; }
  .console-badge {
    font-size: var(--ha-font-size-s, 12px);
    flex-shrink: 0;
    padding: 1px 5px;
    border-radius: 4px;
    font-weight: var(--ha-font-weight-medium, 500);
  }
  .console-badge.pending { color: var(--text3); }
  .console-badge.ok      { color: var(--success-color); }
  .console-badge.err     { color: var(--error-color); }
  .console-output {
    color: var(--text2);
    font-size: var(--ha-font-size-s, 12px);
    padding: 2px 0 2px 16px;
    white-space: pre-wrap;
    word-break: break-word;
  }
  .console-error-text {
    color: var(--error-color);
    font-size: var(--ha-font-size-s, 12px);
    padding-left: 16px;
  }
  .console-note {
    color: var(--warning-color);
    font-size: var(--ha-font-size-s, 12px);
    padding-left: 16px;
  }
  .console-input-wrap {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 10px 14px;
    border-top: 1px solid var(--border);
    background: var(--bg2);
  }
  .console-prompt-label {
    color: var(--accent);
    font-family: var(--ha-font-family-code, monospace);
    font-size: var(--ha-font-size-m, 14px);
    flex-shrink: 0;
    user-select: none;
  }
  .console-input {
    flex: 1;
    min-width: 0;
    background: var(--bg3, var(--secondary-background-color));
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 7px 10px;
    color: var(--text);
    font-family: var(--ha-font-family-code, monospace);
    font-size: var(--ha-font-size-s, 12px);
    outline: none;
    caret-color: var(--accent);
    transition: border-color 0.15s;
  }
  .console-input:focus { border-color: var(--accent); }

  /* ── Console command list ── */
  .cmd-list {
    padding: 4px 0 8px;
    overflow-y: auto;
    flex: 1;
  }
  .cmd-list-title {
    font-size: var(--ha-font-size-s, 12px);
    font-weight: var(--ha-font-weight-medium, 500);
    color: var(--text3);
    padding: 8px 14px 4px;
  }
  .cmd-item {
    padding: 5px 14px;
    cursor: pointer;
    border-radius: 6px;
    margin: 1px 6px;
    transition: background 0.12s;
  }
  .cmd-item:hover { background: var(--bg3, var(--secondary-background-color)); }
  .cmd-sig {
    font-family: var(--ha-font-family-code, monospace);
    font-size: var(--ha-font-size-s, 12px);
    color: var(--accent);
    word-break: break-all;
  }
  .cmd-desc {
    font-size: var(--ha-font-size-s, 12px);
    color: var(--text3);
    margin-top: 1px;
  }
`;
