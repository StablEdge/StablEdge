// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PERSIST_KEY } from "../platform/storage";
import { LOW_GRAPHICS_ATTR, LOW_GRAPHICS_DEFAULT } from "../shared/theme/constants";

async function loadStore() {
  vi.resetModules();
  return (await import("./themeStore")).useThemeStore;
}

function persisted(): Record<string, unknown> {
  const raw = localStorage.getItem(PERSIST_KEY.THEME_STORAGE);
  return raw ? (JSON.parse(raw) as { state: Record<string, unknown> }).state : {};
}

describe("低图形模式", () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute(LOW_GRAPHICS_ATTR);
  });

  // 主线默认关、Win10 专版默认开，两边共用这条用例：只断言"跟随 LOW_GRAPHICS_DEFAULT"。
  it("没有持久化值时取 LOW_GRAPHICS_DEFAULT，根节点标记与之一致", async () => {
    const store = await loadStore();
    expect(store.getState().lowGraphics).toBe(LOW_GRAPHICS_DEFAULT);
    expect(document.documentElement.hasAttribute(LOW_GRAPHICS_ATTR)).toBe(LOW_GRAPHICS_DEFAULT);
  });

  it("切换开关时根节点属性跟着挂上、撤掉，并写进持久化", async () => {
    const store = await loadStore();
    store.getState().setLowGraphics(true);
    expect(document.documentElement.hasAttribute(LOW_GRAPHICS_ATTR)).toBe(true);
    expect(persisted().lowGraphics).toBe(true);

    store.getState().setLowGraphics(false);
    expect(document.documentElement.hasAttribute(LOW_GRAPHICS_ATTR)).toBe(false);
    expect(persisted().lowGraphics).toBe(false);
  });

  it("启动时读到已开启的持久化值，模块加载即挂上标记（不等 React 渲染）", async () => {
    localStorage.setItem(
      PERSIST_KEY.THEME_STORAGE,
      JSON.stringify({ state: { mode: "dark", lowGraphics: true }, version: 0 }),
    );
    const store = await loadStore();
    expect(store.getState().lowGraphics).toBe(true);
    expect(store.getState().mode).toBe("dark");
    expect(document.documentElement.hasAttribute(LOW_GRAPHICS_ATTR)).toBe(true);
  });

  it("旧版持久化里没有这一项或值不合法时回到默认值", async () => {
    localStorage.setItem(
      PERSIST_KEY.THEME_STORAGE,
      JSON.stringify({ state: { mode: "light", lowGraphics: "yes" }, version: 0 }),
    );
    const store = await loadStore();
    expect(store.getState().lowGraphics).toBe(LOW_GRAPHICS_DEFAULT);
  });
});
