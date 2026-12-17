import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";

const root = resolve(process.cwd(), "plugin/com.stabledge.obsidian-notes");
const html = await readFile(resolve(root, "payload/ui/index.html"), "utf8");
const source = await readFile(resolve(root, "payload/ui/app.js"), "utf8");

const STORED_VAULT = {
  version: 3,
  viewMode: "split",
  activeId: "n1",
  notes: [{ id: "n1", title: "一", body: "正文", updated_at: "2026-11-02T00:00:00Z" }],
  lastImport: null,
};

function createBridge({ hostTheme, stored }) {
  const listeners = new Map();
  return {
    emit(name, payload) {
      for (const listener of listeners.get(name) ?? []) listener(payload);
    },
    api: {
      ready: vi.fn(async () => ({ theme: hostTheme, placement: "replace_editor" })),
      events: {
        on: (name, listener) => {
          const set = listeners.get(name) ?? new Set();
          set.add(listener);
          listeners.set(name, set);
          return () => set.delete(listener);
        },
      },
      storage: {
        get: vi.fn(async () => stored),
        set: vi.fn(async () => {}),
        blob: { put: vi.fn(), delete: vi.fn() },
      },
      context: { publish: vi.fn(async () => {}) },
      ui: { setDirty: vi.fn(async () => {}) },
    },
  };
}

/** 加载页面并跑完 initialize() 里串起来的 await。 */
async function boot(options) {
  const dom = new JSDOM(html.replace(/<script[^>]*><\/script>/g, ""), {
    runScripts: "outside-only",
    url: "http://127.0.0.1:17641/secure/plugin-ui/token/index.html",
  });
  const bridge = createBridge(options);
  dom.window.stabledgePlugin = bridge.api;
  dom.window.eval(source);
  await settle();
  return { dom, bridge };
}

async function settle() {
  for (let tick = 0; tick < 20; tick += 1) await Promise.resolve();
}

function lastSnapshot(bridge) {
  return bridge.api.context.publish.mock.calls.at(-1)[0];
}

describe("obsidian-notes theme follows the host", () => {
  it("follows the host theme by default", async () => {
    const { dom, bridge } = await boot({ hostTheme: "light", stored: STORED_VAULT });
    const htmlEl = dom.window.document.documentElement;

    expect(htmlEl.dataset.theme).toBe("light");
    expect(dom.window.document.body.classList.contains("theme-dark")).toBe(false);
    expect(lastSnapshot(bridge).theme).toBe("light");
    expect(bridge.api.storage.set.mock.calls.at(-1)[1]).not.toHaveProperty("theme");
    dom.window.close();
  });

  it("lets theme_set override temporarily until the host changes theme", async () => {
    const { dom, bridge } = await boot({ hostTheme: "dark", stored: STORED_VAULT });
    const htmlEl = dom.window.document.documentElement;

    bridge.emit("agent.custom", { event: "theme_set", payload: { theme: "light" } });
    await settle();
    expect(htmlEl.dataset.theme).toBe("light");
    expect(lastSnapshot(bridge).theme).toBe("light");
    for (const [, written] of bridge.api.storage.set.mock.calls) {
      expect(written).not.toHaveProperty("theme");
    }

    bridge.emit("host.theme_changed", { theme: "dark" });
    expect(htmlEl.dataset.theme).toBe("dark");
    dom.window.close();
  });

  it("ignores a theme left in storage by older versions", async () => {
    const { dom, bridge } = await boot({
      hostTheme: "dark",
      stored: { ...STORED_VAULT, theme: "light" },
    });

    expect(dom.window.document.documentElement.dataset.theme).toBe("dark");
    expect(lastSnapshot(bridge).theme).toBe("dark");
    expect(bridge.api.storage.set.mock.calls.at(-1)[1]).not.toHaveProperty("theme");
    dom.window.close();
  });
});
