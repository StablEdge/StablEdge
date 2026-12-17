import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";

const root = resolve(process.cwd(), "plugin/com.stabledge.desk-pet");
const html = await readFile(resolve(root, "payload/ui/pet.html"), "utf8");
// 按 pet.html 里 <script defer> 的顺序加载，顺带保证页面确实引入了每个脚本。
const scriptNames = [...html.matchAll(/<script defer src="([^"]+)"><\/script>/g)].map((match) => match[1]);
const sources = await Promise.all(scriptNames.map((name) => readFile(resolve(root, "payload/ui", name), "utf8")));

const PROFILE_KEY = "desk_pet_profile_v1";
const THREAD_KEY = "desk_pet_thread_v1";
const ALL_LAYOUTS = ["pet", "menu", "setup"];
const FULL_GRANTS = ["ui.window", "storage.kv", "agent.lite"];
const FLOWER = { shape: "flower", color: "rose", eyes: "closed", mouth: "smile" };

function savedProfile(appearance = FLOWER, extra = {}) {
  return { version: 1, appearance, locked_at: 1_700_000_000_000, quiet: false, ...extra };
}

function createBridge({ stored = {}, getRejects = false, lite = true, granted = FULL_GRANTS, caps = {} } = {}) {
  const listeners = new Map();
  const store = new Map(Object.entries(stored));
  const api = {
    ready: vi.fn(async () => ({ granted_permissions: granted, theme: "light", locale: "zh-CN", messages: {} })),
    events: {
      on: (name, listener) => {
        const set = listeners.get(name) ?? new Set();
        set.add(listener);
        listeners.set(name, set);
        return () => set.delete(listener);
      },
    },
    storage: {
      get: vi.fn(async (key) => {
        if (getRejects) throw new Error("kv unavailable");
        return store.has(key) ? store.get(key) : null;
      }),
      set: vi.fn(async (key, value) => void store.set(key, value)),
      delete: vi.fn(async (key) => void store.delete(key)),
    },
    window: {
      capabilities: vi.fn(async () => ({ platform: "windows", chrome: "none", transparent: true, layouts: ALL_LAYOUTS, ...caps })),
      setLayout: vi.fn(async () => ({ size: { width: 460, height: 520 } })),
      startDragging: vi.fn(async () => null),
      close: vi.fn(async () => null),
    },
    ui: { close: vi.fn(async () => null) },
  };
  if (lite) {
    api.agent = {
      lite: {
        send: vi.fn(async () => ({ run_id: "run-1", thread_id: "thread-1", queued: false })),
        reveal: vi.fn(async () => null),
      },
    };
  }
  return {
    api,
    store,
    emit(name, payload) {
      for (const listener of listeners.get(name) ?? []) listener(payload);
    },
  };
}

async function settle() {
  for (let tick = 0; tick < 20; tick += 1) await new Promise((done) => setTimeout(done, 0));
}

async function boot(options = {}, { reducedMotion = false } = {}) {
  const dom = new JSDOM(html, { runScripts: "outside-only", url: "http://127.0.0.1:17641/secure/plugin-ui/token/pet.html" });
  const bridge = createBridge(options);
  dom.window.stabledgePlugin = bridge.api;
  if (reducedMotion) dom.window.matchMedia = () => ({ matches: true, addEventListener() {} });
  for (const source of sources) dom.window.eval(source);
  await settle();
  const $ = (selector) => dom.window.document.querySelector(selector);
  const click = async (selector) => {
    $(selector).click();
    await settle();
  };
  const figure = () => $("#figure svg");
  const openMenu = async () => {
    $("#pet").dispatchEvent(new dom.window.MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    await settle();
  };
  return { dom, bridge, $, click, figure, openMenu };
}

describe("desk-pet first run and designer", () => {
  it("opens the designer when nothing is saved", async () => {
    const { dom, bridge, $ } = await boot();
    expect($("#setup").hidden).toBe(false);
    expect($("#stage").hidden).toBe(true);
    expect($(".setup-card")).not.toBeNull();
    expect($('[data-action="cancel"]')).toBeNull();
    expect(bridge.api.window.setLayout).toHaveBeenCalledWith("setup");
    dom.window.close();
  });

  it("locks the look only after the second confirmation", async () => {
    const { dom, bridge, $, click, figure } = await boot();
    await click('.setup-option[data-key="joyful"]');
    await click('[data-action="confirm"]');
    expect($(".setup-confirm").hidden).toBe(false);
    expect(bridge.api.storage.set).not.toHaveBeenCalled();

    await click('[data-action="confirm-ok"]');
    expect(bridge.api.storage.set).toHaveBeenCalledWith(
      PROFILE_KEY,
      expect.objectContaining({ version: 1, appearance: FLOWER, quiet: false, locked_at: expect.any(Number) }),
    );
    expect($("#stage").hidden).toBe(false);
    expect($("#setup").hidden).toBe(true);
    expect(figure().getAttribute("data-shape")).toBe("flower");
    expect(bridge.api.window.setLayout).toHaveBeenLastCalledWith("pet");
    dom.window.close();
  });

  it("goes back to the designer from the confirmation without saving", async () => {
    const { dom, bridge, $, click } = await boot();
    await click('[data-action="confirm"]');
    await click('[data-action="confirm-back"]');
    expect($(".setup-confirm").hidden).toBe(true);
    expect($("#setup").hidden).toBe(false);
    expect(bridge.api.storage.set).not.toHaveBeenCalled();
    dom.window.close();
  });

  it("shows the saved pet straight away", async () => {
    const { dom, $, figure } = await boot({ stored: { [PROFILE_KEY]: savedProfile() } });
    expect($("#setup").hidden).toBe(true);
    expect($("#stage").hidden).toBe(false);
    expect(figure().getAttribute("data-shape")).toBe("flower");
    expect(figure().getAttribute("data-color")).toBe("rose");
    dom.window.close();
  });

  it.each([
    ["wrong version", { stored: { [PROFILE_KEY]: savedProfile(FLOWER, { version: 2 }) } }],
    ["missing appearance", { stored: { [PROFILE_KEY]: { version: 1, locked_at: 1 } } }],
    ["non-string part", { stored: { [PROFILE_KEY]: savedProfile({ ...FLOWER, eyes: 3 }) } }],
    ["storage failure", { getRejects: true }],
  ])("treats %s as no profile", async (_label, options) => {
    const { dom, $ } = await boot(options);
    expect($("#setup").hidden).toBe(false);
    expect($("#stage").hidden).toBe(true);
    dom.window.close();
  });

  it("falls back to the first option for unknown part ids", async () => {
    const odd = { shape: "blob", color: "neon", eyes: "laser", mouth: "beak" };
    const { dom, figure } = await boot({ stored: { [PROFILE_KEY]: savedProfile(odd) } });
    expect(figure().getAttribute("data-shape")).toBe("circle");
    expect(figure().getAttribute("data-color")).toBe("pink");
    expect(figure().getAttribute("data-eyes")).toBe("closed");
    expect(figure().getAttribute("data-mouth")).toBe("none");
    expect(dom.window.DeskPet.storage.normalizeAppearance(null)).toEqual({ shape: "circle", color: "pink", eyes: "closed", mouth: "none" });
    dom.window.close();
  });
});

describe("desk-pet context menu", () => {
  it("asks again before redesigning and restores the old look on cancel", async () => {
    const { dom, bridge, $, click, figure, openMenu } = await boot({ stored: { [PROFILE_KEY]: savedProfile() } });
    await openMenu();
    expect($("#menu").hidden).toBe(false);
    expect(bridge.api.window.setLayout).toHaveBeenCalledWith("menu");

    await click('[data-key="redesign"]');
    expect($('[data-key="redesign-ok"]')).not.toBeNull();
    expect($("#setup").hidden).toBe(true);

    await click('[data-key="redesign-ok"]');
    expect($("#setup").hidden).toBe(false);
    await click('.setup-tab[data-tab="shape"]');
    await click('.setup-option[data-key="square"]');
    await click('[data-action="cancel"]');

    expect($("#stage").hidden).toBe(false);
    expect(figure().getAttribute("data-shape")).toBe("flower");
    expect(bridge.api.storage.set).not.toHaveBeenCalledWith(PROFILE_KEY, expect.anything());
    dom.window.close();
  });

  it("saves the quiet toggle with the profile", async () => {
    const { dom, bridge, click, openMenu } = await boot({ stored: { [PROFILE_KEY]: savedProfile() } });
    await openMenu();
    await click('[data-key="quiet"]');
    expect(bridge.api.storage.set).toHaveBeenCalledWith(PROFILE_KEY, expect.objectContaining({ quiet: true, appearance: FLOWER }));
    dom.window.close();
  });

  it("closes its own window from the menu", async () => {
    const { dom, bridge, click, openMenu } = await boot({ stored: { [PROFILE_KEY]: savedProfile() } });
    await openMenu();
    await click('[data-key="close"]');
    expect(bridge.api.window.close).toHaveBeenCalled();
    dom.window.close();
  });

  it.each([
    ["agent.lite is missing", { lite: false }],
    ["agent.lite is not granted", { granted: ["ui.window", "storage.kv"] }],
  ])("hides the ask entry when %s", async (_label, options) => {
    const { dom, $, openMenu } = await boot({ stored: { [PROFILE_KEY]: savedProfile() }, ...options });
    await openMenu();
    expect($('[data-key="redesign"]')).not.toBeNull();
    expect($('[data-key="ask"]')).toBeNull();
    dom.window.close();
  });

  it("keeps the menu inside the small window when layouts are unavailable", async () => {
    const { dom, bridge, $, openMenu } = await boot({ stored: { [PROFILE_KEY]: savedProfile() }, caps: { layouts: [] } });
    await openMenu();
    expect($("#menu").hidden).toBe(false);
    expect(bridge.api.window.setLayout).not.toHaveBeenCalled();
    expect(dom.window.document.body.classList.contains("menu-wide")).toBe(false);
    dom.window.close();
  });

  it("falls back to the theme background when transparency is off", async () => {
    const { dom } = await boot({ stored: { [PROFILE_KEY]: savedProfile() }, caps: { transparent: false } });
    expect(dom.window.document.documentElement.classList.contains("opaque")).toBe(true);
    dom.window.close();
  });
});

describe("desk-pet agent.lite link", () => {
  it("sends the question to a new thread, then reuses it", async () => {
    const { dom, bridge, $, click, openMenu } = await boot({ stored: { [PROFILE_KEY]: savedProfile() } });
    const ask = async (text) => {
      await openMenu();
      await click('[data-key="ask"]');
      $(".menu-input").value = text;
      await click('[data-key="ask-send"]');
    };
    await ask("今天天气怎么样");
    expect(bridge.api.agent.lite.send).toHaveBeenLastCalledWith({ message: "今天天气怎么样", thread: { kind: "new", title: "桌宠" } });
    expect(bridge.store.get(THREAD_KEY)).toEqual({ thread_id: "thread-1" });

    await ask("再说一句");
    expect(bridge.api.agent.lite.send).toHaveBeenLastCalledWith({ message: "再说一句", thread: { kind: "id", thread_id: "thread-1" } });
    dom.window.close();
  });

  it("starts a new thread once when the saved one is gone", async () => {
    const { dom, bridge, $, click, openMenu } = await boot({
      stored: { [PROFILE_KEY]: savedProfile(), [THREAD_KEY]: { thread_id: "gone" } },
    });
    bridge.api.agent.lite.send.mockRejectedValueOnce({ code: "PLUGIN_AGENT_LITE_THREAD_NOT_FOUND" });
    await openMenu();
    await click('[data-key="ask"]');
    $(".menu-input").value = "在吗";
    await click('[data-key="ask-send"]');
    expect(bridge.api.agent.lite.send).toHaveBeenCalledTimes(2);
    expect(bridge.api.agent.lite.send).toHaveBeenLastCalledWith({ message: "在吗", thread: { kind: "new", title: "桌宠" } });
    dom.window.close();
  });

  it("maps every run phase to a mood and a bubble", async () => {
    const { dom, bridge, $, figure } = await boot({ stored: { [PROFILE_KEY]: savedProfile() } });
    const run = (payload) => bridge.emit("agent.lite.run", { run_id: "run-1", thread_id: "thread-1", ...payload });
    const mood = () => figure().getAttribute("data-mood");
    const bubble = $("#bubble");

    run({ phase: "queued" });
    expect(mood()).toBe("thinking");
    run({ phase: "tool", tool_name: "web_search", status: "started" });
    expect(mood()).toBe("focused");
    expect(figure().getAttribute("data-pose")).toBe("tabletStand");
    run({ phase: "tool", tool_name: "web_search", status: "finished" });
    expect(mood()).toBe("thinking");
    run({ phase: "waiting", reason: "approval" });
    expect(mood()).toBe("queued");
    expect(bubble.textContent).toBe("需要你去主窗口处理");
    expect(bubble.classList.contains("show")).toBe(true);
    run({ phase: "completed", text: "好".repeat(80) });
    expect(mood()).toBe("almost");
    expect(bubble.textContent).toBe(`${"好".repeat(48)}…`);
    // 气泡和头顶的星星抢同一块地方：气泡显示时道具由 CSS 藏起。
    expect($("#pet").classList.contains("has-bubble")).toBe(true);
    expect(figure().querySelector(".dp-head-prop")).not.toBeNull();
    run({ phase: "failed", code: "X", message: "boom" });
    expect(mood()).toBe("left");
    expect(bubble.textContent).toBe("哎呀，没问成");
    run({ phase: "stopped" });
    expect(mood()).toBe("");
    expect(bubble.classList.contains("show")).toBe(false);
    expect($("#pet").classList.contains("has-bubble")).toBe(false);
    dom.window.close();
  });

  it("opens the thread when the reply bubble is clicked", async () => {
    const { dom, bridge, $ } = await boot({ stored: { [PROFILE_KEY]: savedProfile() } });
    bridge.emit("agent.lite.run", { run_id: "run-1", thread_id: "thread-9", phase: "completed", text: "好了" });
    $("#bubble").click();
    expect(bridge.api.agent.lite.reveal).toHaveBeenCalledWith("thread-9");
    dom.window.close();
  });
});

describe("desk-pet motion", () => {
  it("bounces on click and animates props normally", async () => {
    const { dom, $, click } = await boot();
    expect(dom.window.document.querySelectorAll("animate, animateTransform").length).toBeGreaterThan(0);
    await click('[data-action="confirm"]');
    await click('[data-action="confirm-ok"]');
    $("#pet").click();
    expect($("#action").classList.contains("bounce")).toBe(true);
    dom.window.close();
  });

  it("turns every animation off under reduced motion", async () => {
    const { dom, $, click } = await boot({}, { reducedMotion: true });
    const doc = dom.window.document;
    expect(doc.documentElement.classList.contains("reduced-motion")).toBe(true);
    expect(doc.querySelectorAll("animate, animateTransform").length).toBe(0);
    await click('[data-action="confirm"]');
    await click('[data-action="confirm-ok"]');
    $("#pet").click();
    expect($("#action").classList.contains("bounce")).toBe(false);
    expect(doc.querySelectorAll("animate, animateTransform").length).toBe(0);
    dom.window.close();
  });
});
