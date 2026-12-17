// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PERSIST_KEY } from "../platform/storage";
import {
  BACKDROP_STYLES,
  DEFAULT_BACKDROP_STYLE,
  effectiveBackdropStyle,
  isExpectedBackdropReason,
  resolveBackdropStyle,
} from "../shared/theme/backdropStyle";

async function loadStoreModule() {
  vi.resetModules();
  return import("./themeStore");
}

function seed(state: Record<string, unknown>): void {
  localStorage.setItem(PERSIST_KEY.THEME_STORAGE, JSON.stringify({ state, version: 0 }));
}

function persisted(): Record<string, unknown> {
  const raw = localStorage.getItem(PERSIST_KEY.THEME_STORAGE);
  return raw ? (JSON.parse(raw) as { state: Record<string, unknown> }).state : {};
}

describe("窗口背景档位", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("只有三档，没有液态玻璃；默认弱透明，老用户外观不变", async () => {
    expect([...BACKDROP_STYLES]).toEqual(["clear", "soft", "solid"]);
    expect(DEFAULT_BACKDROP_STYLE).toBe("soft");
    const { useThemeStore } = await loadStoreModule();
    expect(useThemeStore.getState().backdropStyle).toBe("soft");
  });

  it("旧存储里没有这一项时落到弱透明，其它字段照常恢复", async () => {
    seed({ mode: "dark", fontSize: "lg", lowGraphics: false });
    const { useThemeStore } = await loadStoreModule();
    expect(useThemeStore.getState().backdropStyle).toBe("soft");
    expect(useThemeStore.getState().mode).toBe("dark");
    expect(useThemeStore.getState().fontSize).toBe("lg");
  });

  it("非法值（含 mac 的 glass）回落弱透明", async () => {
    for (const bad of ["glass", "SOLID", 3, null]) {
      seed({ backdropStyle: bad });
      const { useThemeStore } = await loadStoreModule();
      expect(useThemeStore.getState().backdropStyle).toBe("soft");
    }
    expect(resolveBackdropStyle(undefined)).toBe("soft");
  });

  it("持久化值启动即恢复，切换后写回存储", async () => {
    seed({ backdropStyle: "solid" });
    const { useThemeStore } = await loadStoreModule();
    expect(useThemeStore.getState().backdropStyle).toBe("solid");
    useThemeStore.getState().setBackdropStyle("clear");
    expect(persisted().backdropStyle).toBe("clear");
    expect(persisted()).not.toHaveProperty("nativeBackdropDisabled");
  });

  it("低图形模式或宿主关闭背板（Win10 专版）时生效档位强制纯色", async () => {
    const { useThemeStore, selectEffectiveBackdropStyle } = await loadStoreModule();
    // 显式关掉：Win10 专版的 LOW_GRAPHICS_DEFAULT 为 true。
    useThemeStore.getState().setLowGraphics(false);
    useThemeStore.getState().setBackdropStyle("clear");
    expect(selectEffectiveBackdropStyle(useThemeStore.getState())).toBe("clear");
    useThemeStore.getState().setLowGraphics(true);
    expect(selectEffectiveBackdropStyle(useThemeStore.getState())).toBe("solid");
    useThemeStore.getState().setLowGraphics(false);
    useThemeStore.getState()._setNativeBackdropDisabled(true);
    expect(selectEffectiveBackdropStyle(useThemeStore.getState())).toBe("solid");
    expect(useThemeStore.getState().backdropStyle).toBe("clear");
    expect(effectiveBackdropStyle("soft", false)).toBe("soft");
  });

  it("纯色 / 进岛 / Win10 关闭是宿主主动不套背板，不报警", () => {
    expect(isExpectedBackdropReason("style_solid")).toBe(true);
    expect(isExpectedBackdropReason("suppressed")).toBe(true);
    expect(isExpectedBackdropReason("disabled")).toBe(true);
    expect(isExpectedBackdropReason("apply_failed")).toBe(false);
    expect(isExpectedBackdropReason(null)).toBe(false);
  });
});
