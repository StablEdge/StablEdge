// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PERSIST_KEY } from "../platform/storage";
import {
  BACKDROP_STYLES,
  DEFAULT_BACKDROP_STYLE,
  availableBackdropStyles,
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

  it("Windows 只有三档，没有液态玻璃；默认弱透明，老用户外观不变", async () => {
    // mac 分支：档位全集多一个 glass（§25），非 macOS 设置页不列出。
    expect([...BACKDROP_STYLES]).toEqual(["clear", "soft", "solid", "glass"]);
    expect([...availableBackdropStyles(false)]).toEqual(["clear", "soft", "solid"]);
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

// ---- mac 分支（合并保护清单 §22 / §25）：以下用例显式传平台，不依赖 jsdom 的 UA。
describe("窗口背景档位（macOS）", () => {
  it("macOS 多一档液态玻璃，默认透明", async () => {
    const { platformBackdropStyles, platformDefaultBackdropStyle } = await loadStoreModule();
    expect([...platformBackdropStyles(true)]).toEqual(["clear", "soft", "solid", "glass"]);
    expect(platformDefaultBackdropStyle(true)).toBe("clear");
  });

  it("macOS 升级用户（存储里没有该字段）与损坏值都回落透明，glass 保留", () => {
    expect(resolveBackdropStyle(undefined, true)).toBe("clear");
    expect(resolveBackdropStyle("opaque", true)).toBe("clear");
    expect(resolveBackdropStyle(3, true)).toBe("clear");
    expect(resolveBackdropStyle("soft", true)).toBe("soft");
    expect(resolveBackdropStyle("glass", true)).toBe("glass");
    expect(resolveBackdropStyle("glass", false)).toBe("soft");
  });
});

describe("系统主题来源", () => {
  it("macOS 宿主里不信任 prefers-color-scheme（窗口外观已按 App 主题设置）", async () => {
    const { shouldTrustMatchMedia } = await loadStoreModule();
    expect(shouldTrustMatchMedia(true, true)).toBe(false);
  });

  it("Windows 宿主、web 预览 / 单测照旧信任", async () => {
    const { shouldTrustMatchMedia } = await loadStoreModule();
    expect(shouldTrustMatchMedia(false, true)).toBe(true);
    expect(shouldTrustMatchMedia(true, false)).toBe(true);
    expect(shouldTrustMatchMedia(false, false)).toBe(true);
  });
});
