// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PERSIST_KEY } from "../platform/storage";
import { MOTION_PREF_ALWAYS, MOTION_PREF_SYSTEM } from "../shared/theme/motionPreference";
import { MOTION_FORCED_ATTR } from "../shared/ui/motion/constants";

async function loadStore() {
  vi.resetModules();
  return (await import("./themeStore")).useThemeStore;
}

function persisted(): Record<string, unknown> {
  const raw = localStorage.getItem(PERSIST_KEY.THEME_STORAGE);
  return raw ? (JSON.parse(raw) as { state: Record<string, unknown> }).state : {};
}

function seed(state: Record<string, unknown>): void {
  localStorage.setItem(PERSIST_KEY.THEME_STORAGE, JSON.stringify({ state, version: 0 }));
}

describe("动效设置", () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute(MOTION_FORCED_ATTR);
  });

  it("没有持久化值时跟随系统、提示没关过，根节点不挂属性", async () => {
    const store = await loadStore();
    expect(store.getState().motionPreference).toBe(MOTION_PREF_SYSTEM);
    expect(store.getState().motionOffNoticeDismissed).toBe(false);
    expect(document.documentElement.hasAttribute(MOTION_FORCED_ATTR)).toBe(false);
  });

  it("切到始终开启再切回，根节点属性跟着挂上、撤掉，并写进持久化", async () => {
    const store = await loadStore();
    store.getState().setMotionPreference(MOTION_PREF_ALWAYS);
    expect(document.documentElement.hasAttribute(MOTION_FORCED_ATTR)).toBe(true);
    expect(persisted().motionPreference).toBe(MOTION_PREF_ALWAYS);

    store.getState().setMotionPreference(MOTION_PREF_SYSTEM);
    expect(document.documentElement.hasAttribute(MOTION_FORCED_ATTR)).toBe(false);
    expect(persisted().motionPreference).toBe(MOTION_PREF_SYSTEM);
  });

  it("关掉提示写进持久化，重启后仍记得", async () => {
    const store = await loadStore();
    store.getState().dismissMotionOffNotice();
    expect(persisted().motionOffNoticeDismissed).toBe(true);
    const reloaded = await loadStore();
    expect(reloaded.getState().motionOffNoticeDismissed).toBe(true);
  });

  it("启动时读到始终开启，模块加载即挂上属性（不等 React 渲染）", async () => {
    seed({ motionPreference: MOTION_PREF_ALWAYS });
    const store = await loadStore();
    expect(store.getState().motionPreference).toBe(MOTION_PREF_ALWAYS);
    expect(document.documentElement.hasAttribute(MOTION_FORCED_ATTR)).toBe(true);
  });

  it("旧版持久化里没有这两项或值不合法时回到默认值", async () => {
    seed({ mode: "light", motionPreference: "never", motionOffNoticeDismissed: "yes" });
    const store = await loadStore();
    expect(store.getState().motionPreference).toBe(MOTION_PREF_SYSTEM);
    expect(store.getState().motionOffNoticeDismissed).toBe(false);
    expect(store.getState().mode).toBe("light");
  });
});
