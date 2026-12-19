// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PERSIST_KEY } from "../platform/storage";
import { LOW_GRAPHICS_ATTR, LOW_GRAPHICS_LOCK } from "../shared/theme/constants";
import { BACKDROP_STYLE_SOLID } from "../shared/theme/backdropStyle";

async function loadStore() {
  vi.resetModules();
  return import("./themeStore");
}

function persisted(): Record<string, unknown> {
  const raw = localStorage.getItem(PERSIST_KEY.THEME_STORAGE);
  return raw ? (JSON.parse(raw) as { state: Record<string, unknown> }).state : {};
}

function rootMarked(): boolean {
  return document.documentElement.hasAttribute(LOW_GRAPHICS_ATTR);
}

describe("低图形模式锁定", () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute(LOW_GRAPHICS_ATTR);
  });

  it("默认不锁定，生效值跟随用户偏好", async () => {
    const mod = await loadStore();
    const state = mod.useThemeStore.getState();
    expect(state.lowGraphicsLock).toBe(LOW_GRAPHICS_LOCK.NONE);
    expect(mod.selectLowGraphicsLocked(state)).toBe(false);
    expect(mod.selectEffectiveLowGraphics(state)).toBe(state.lowGraphics);
  });

  it("偏好关闭时锁定：生效值为开、根节点挂标记、背景强制纯色，偏好本身不变", async () => {
    const mod = await loadStore();
    const store = mod.useThemeStore;
    store.setState({ lowGraphics: false, backdropStyle: "clear" });
    store.getState()._setLowGraphicsLock(LOW_GRAPHICS_LOCK.LOCKED);

    const state = store.getState();
    expect(mod.selectEffectiveLowGraphics(state)).toBe(true);
    expect(mod.selectLowGraphicsLocked(state)).toBe(true);
    expect(mod.selectEffectiveBackdropStyle(state)).toBe(BACKDROP_STYLE_SOLID);
    expect(rootMarked()).toBe(true);
    expect(state.lowGraphics).toBe(false);
    expect(persisted().lowGraphics).toBe(false);
    expect(persisted()).not.toHaveProperty("lowGraphicsLock");
  });

  it("解除锁定后回到用户偏好", async () => {
    const mod = await loadStore();
    const store = mod.useThemeStore;
    store.setState({ lowGraphics: false });
    store.getState()._setLowGraphicsLock(LOW_GRAPHICS_LOCK.LOCKED);
    store.getState()._setLowGraphicsLock(LOW_GRAPHICS_LOCK.NONE);
    expect(mod.selectEffectiveLowGraphics(store.getState())).toBe(false);
    expect(rootMarked()).toBe(false);
  });

  it("锁定期间 setLowGraphics 不改偏好，也不改持久化值", async () => {
    const mod = await loadStore();
    const store = mod.useThemeStore;
    store.getState().setLowGraphics(false);
    store.getState()._setLowGraphicsLock(LOW_GRAPHICS_LOCK.LOCKED);
    store.getState().setLowGraphics(true);
    expect(store.getState().lowGraphics).toBe(false);
    expect(persisted().lowGraphics).toBe(false);

    store.getState()._setLowGraphicsLock(LOW_GRAPHICS_LOCK.NONE);
    store.getState().setLowGraphics(true);
    expect(store.getState().lowGraphics).toBe(true);
  });

  it("待定：按低图形渲染，但不算锁定，用户仍可改偏好", async () => {
    const mod = await loadStore();
    const store = mod.useThemeStore;
    store.setState({ lowGraphics: false });
    store.getState()._setLowGraphicsLock(LOW_GRAPHICS_LOCK.PENDING);
    expect(mod.selectEffectiveLowGraphics(store.getState())).toBe(true);
    expect(mod.selectLowGraphicsLocked(store.getState())).toBe(false);
    expect(rootMarked()).toBe(true);

    store.getState().setLowGraphics(true);
    expect(store.getState().lowGraphics).toBe(true);
  });
});
