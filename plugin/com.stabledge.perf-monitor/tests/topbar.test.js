import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";

const root = resolve(process.cwd(), "plugin/com.stabledge.perf-monitor");
const html = await readFile(resolve(root, "payload/ui/topbar.html"), "utf8");
const source = await readFile(resolve(root, "payload/ui/topbar.js"), "utf8");

const SAMPLE = {
  cpu_percent: 37.4,
  memory_percent: 61.8,
  uptime_seconds: 90_000,
  sampled_at: "2026-08-05T09:00:00Z",
};

function createBridge() {
  const listeners = new Map();
  return {
    emit(name, payload) {
      for (const listener of listeners.get(name) ?? []) listener(payload);
    },
    api: {
      ready: vi.fn(async () => ({ theme: "dark", locale: "zh-CN", messages: {} })),
      events: {
        on: (name, listener) => {
          const set = listeners.get(name) ?? new Set();
          set.add(listener);
          listeners.set(name, set);
          return () => set.delete(listener);
        },
      },
      services: { invoke: vi.fn(async () => SAMPLE) },
    },
  };
}

function createDom() {
  return new JSDOM(html, {
    runScripts: "outside-only",
    url: "http://127.0.0.1:17641/secure/plugin-ui/token/topbar.html",
  });
}

/** 让 initialize() 里串起来的 ready / sample 两跳 await 跑完。 */
async function settle() {
  for (let tick = 0; tick < 5; tick += 1) await Promise.resolve();
}

describe("perf-monitor topbar entrypoint", () => {
  /**
   * 宿主注入的 bridge 是同步脚本，而本页用 `defer` 引入 topbar.js，所以脚本执行时
   * `stabledge:ready` 往往已经广播完了。这条路径断掉过一次，表现是顶栏永远停在
   * 占位文案 `CPU -- · MEM --`。
   */
  it("initializes when the bridge is already installed before the script runs", async () => {
    const dom = createDom();
    const bridge = createBridge();
    dom.window.stabledgePlugin = bridge.api;

    dom.window.eval(source);
    await settle();

    expect(bridge.api.ready).toHaveBeenCalled();
    expect(bridge.api.services.invoke).toHaveBeenCalledWith("host.system_metrics", "sample");
    expect(dom.window.document.querySelector("#metrics").textContent).toContain("CPU 37%");
    dom.window.close();
  });

  it("initializes when the bridge announces itself after the script runs", async () => {
    const dom = createDom();
    const bridge = createBridge();

    dom.window.eval(source);
    await settle();
    expect(bridge.api.ready).not.toHaveBeenCalled();

    dom.window.stabledgePlugin = bridge.api;
    dom.window.dispatchEvent(new dom.window.CustomEvent("stabledge:ready"));
    await settle();

    expect(bridge.api.ready).toHaveBeenCalled();
    expect(dom.window.document.querySelector("#metrics").textContent).toContain("CPU 37%");
    dom.window.close();
  });

  it("applies the host theme and follows later theme changes", async () => {
    const dom = createDom();
    const bridge = createBridge();
    dom.window.stabledgePlugin = bridge.api;

    dom.window.eval(source);
    await settle();
    expect(dom.window.document.documentElement.dataset.theme).toBe("dark");

    bridge.emit("host.theme_changed", { theme: "light" });
    expect(dom.window.document.documentElement.dataset.theme).toBe("light");
    dom.window.close();
  });

  it("keeps the last good sample when a poll fails", async () => {
    const dom = createDom();
    const bridge = createBridge();
    dom.window.stabledgePlugin = bridge.api;

    dom.window.eval(source);
    await settle();
    const rendered = dom.window.document.querySelector("#metrics").textContent;

    bridge.api.services.invoke.mockRejectedValueOnce(new Error("host service unavailable"));
    await settle();

    expect(dom.window.document.querySelector("#metrics").textContent).toBe(rendered);
    dom.window.close();
  });
});
