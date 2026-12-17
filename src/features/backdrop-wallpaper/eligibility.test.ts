// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import type { BackdropWallpaper } from "../../platform/backdropWallpaper";
import { LOW_GRAPHICS_LOCK } from "../../shared/theme/constants";
import { useThemeStore } from "../../stores/themeStore";
import {
  isWallpaperWindow,
  readThemeInputs,
  readyWallpaper,
  wallpaperConditionsMet,
  type WallpaperConditions,
} from "./eligibility";

const DATA_URL = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";
const SOURCE_KEY = "0123456789abcdef0123456789abcdef";

const MET: WallpaperConditions = {
  nativeBackdrop: "none",
  nativeBackdropReason: "unsupported",
  appForm: null,
  effectiveLowGraphics: false,
  effectiveBackdropStyle: "soft",
};

function ready(overrides: Partial<BackdropWallpaper> = {}): BackdropWallpaper {
  return { status: "ready", reason: "ok", dataUrl: DATA_URL, sourceKey: SOURCE_KEY, ...overrides };
}

beforeEach(() => {
  const store = useThemeStore.getState();
  store._setLowGraphicsLock(LOW_GRAPHICS_LOCK.NONE);
  store.setLowGraphics(false);
  store.setBackdropStyle("soft");
});

describe("isWallpaperWindow", () => {
  it("Linux 主窗口与工作区窗口才装", () => {
    const linux = { linuxHost: true, pluginWindowShell: false };
    expect(isWallpaperWindow({ ...linux, windowLabel: "main" })).toBe(true);
    expect(isWallpaperWindow({ ...linux, windowLabel: "workspace-1-2" })).toBe(true);
  });

  it("插件窗口壳页、其他窗口与非 Linux 宿主一概不装", () => {
    const linux = { linuxHost: true, pluginWindowShell: false };
    expect(isWallpaperWindow({ ...linux, windowLabel: "plugin-window-1-1" })).toBe(false);
    expect(isWallpaperWindow({ ...linux, windowLabel: "main", pluginWindowShell: true })).toBe(
      false,
    );
    expect(isWallpaperWindow({ ...linux, windowLabel: "plugin-web-1-1" })).toBe(false);
    expect(isWallpaperWindow({ ...linux, windowLabel: "island" })).toBe(false);
    expect(isWallpaperWindow({ ...linux, windowLabel: "mainx" })).toBe(false);
    expect(
      isWallpaperWindow({ linuxHost: false, pluginWindowShell: false, windowLabel: "main" }),
    ).toBe(false);
  });
});

describe("wallpaperConditionsMet", () => {
  it("平台不支持原生背板、非低图形、非纯色、非岛形态时满足", () => {
    expect(wallpaperConditionsMet(MET)).toBe(true);
    expect(wallpaperConditionsMet({ ...MET, effectiveBackdropStyle: "clear" })).toBe(true);
  });

  it("任何一条不满足都不垫壁纸", () => {
    for (const broken of [
      { effectiveLowGraphics: true },
      { effectiveBackdropStyle: "solid" as const },
      { appForm: "island" },
      { nativeBackdrop: null },
      { nativeBackdrop: "mica" },
      { nativeBackdropReason: null },
      { nativeBackdropReason: "command_failed" },
      { nativeBackdropReason: "suppressed" },
      { nativeBackdropReason: "style_solid" },
    ]) {
      expect(wallpaperConditionsMet({ ...MET, ...broken }), JSON.stringify(broken)).toBe(false);
    }
  });
});

describe("readyWallpaper", () => {
  it("ready 且 Data URL 合规时给出图与摘要", () => {
    expect(readyWallpaper(ready())).toEqual({ dataUrl: DATA_URL, sourceKey: SOURCE_KEY });
  });

  it("不可用 / 不适用一律不上图", () => {
    const unavailable = { status: "unavailable", dataUrl: null, sourceKey: null } as const;
    expect(readyWallpaper(ready({ ...unavailable, reason: "format_unsupported" }))).toBeNull();
    expect(readyWallpaper(ready({ status: "not_applicable", reason: "not_linux" }))).toBeNull();
  });

  it("Data URL 不是 JPEG base64、或带了能逃出 url() 的字符时拒收", () => {
    for (const dataUrl of [
      "data:image/png;base64,AAAA",
      'data:image/jpeg;base64,AAAA") , url("https://example.invalid/x',
      "data:image/jpeg;base64,",
      "https://example.invalid/x.jpg",
      null,
    ]) {
      expect(readyWallpaper(ready({ dataUrl })), String(dataUrl)).toBeNull();
    }
  });

  it("缺摘要时拒收", () => {
    expect(readyWallpaper(ready({ sourceKey: null }))).toBeNull();
    expect(readyWallpaper(ready({ sourceKey: "" }))).toBeNull();
  });
});

describe("readThemeInputs（真实 themeStore）", () => {
  it("默认弱透明、低图形关", () => {
    expect(readThemeInputs(useThemeStore.getState())).toMatchObject({
      effectiveLowGraphics: false,
      effectiveBackdropStyle: "soft",
    });
  });

  it("低图形锁定、待定与用户开关都算低图形，且生效档位被压成纯色", () => {
    const store = useThemeStore.getState();
    for (const apply of [
      () => store._setLowGraphicsLock(LOW_GRAPHICS_LOCK.PENDING),
      () => store._setLowGraphicsLock(LOW_GRAPHICS_LOCK.LOCKED),
      () => store.setLowGraphics(true),
    ]) {
      store._setLowGraphicsLock(LOW_GRAPHICS_LOCK.NONE);
      store.setLowGraphics(false);
      apply();
      expect(readThemeInputs(useThemeStore.getState())).toMatchObject({
        effectiveLowGraphics: true,
        effectiveBackdropStyle: "solid",
      });
    }
  });

  it("用户选了纯色", () => {
    useThemeStore.getState().setBackdropStyle("solid");
    expect(readThemeInputs(useThemeStore.getState()).effectiveBackdropStyle).toBe("solid");
  });
});
