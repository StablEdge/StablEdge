// @vitest-environment jsdom
// 壁纸垫底控制器：注入环境下的上图、判定条件和窗口身份。
// 节流刷新、取图失败、卸载见 controller.refresh.test.ts；不传环境时的默认接线见 controller.defaultEnv.test.ts。
import { afterEach, describe, expect, it, vi } from "vitest";
import { BACKDROP_WALLPAPER_IMAGE_VAR, BACKDROP_WALLPAPER_REFRESH_THROTTLE_MS } from "./constants";
import {
  KEY_B,
  URL_A,
  URL_B,
  attrWrites,
  baseTheme,
  disposeInstalled,
  flush,
  harness,
  install,
  ready,
  setOrRemove,
  unavailable,
  wallpaperOn,
} from "./controllerTestHarness";

afterEach(() => {
  disposeInstalled();
});

describe("installBackdropWallpaper：上图", () => {
  it("条件满足且宿主给出 ready 时，先写图片变量再挂开关", async () => {
    const h = harness();
    const setProperty = vi.spyOn(h.root.style, "setProperty");
    const setAttribute = vi.spyOn(h.root, "setAttribute");
    install(h);
    await flush();
    expect(h.fetch).toHaveBeenCalledTimes(1);
    expect(setProperty).toHaveBeenCalledWith(BACKDROP_WALLPAPER_IMAGE_VAR, `url("${URL_A}")`);
    expect(wallpaperOn(h.root)).toBe(true);
    expect(setProperty.mock.invocationCallOrder[0]).toBeLessThan(
      setAttribute.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it("摘要不变时不重写 DOM，换了壁纸才重写", async () => {
    const h = harness();
    const setProperty = vi.spyOn(h.root.style, "setProperty");
    const setAttribute = vi.spyOn(h.root, "setAttribute");
    install(h);
    await flush();
    h.clock.advance(BACKDROP_WALLPAPER_REFRESH_THROTTLE_MS);
    h.focus();
    await flush();
    expect(h.fetch).toHaveBeenCalledTimes(2);
    expect(setProperty).toHaveBeenCalledTimes(1);
    expect(attrWrites(setAttribute)).toBe(1);

    h.fetch.mockResolvedValue(ready(URL_B, KEY_B));
    h.clock.advance(BACKDROP_WALLPAPER_REFRESH_THROTTLE_MS);
    h.focus();
    await flush();
    expect(setProperty).toHaveBeenCalledTimes(2);
    expect(setProperty).toHaveBeenLastCalledWith(BACKDROP_WALLPAPER_IMAGE_VAR, `url("${URL_B}")`);
  });

  it("宿主返回不可用时不挂开关、不写变量", async () => {
    const h = harness();
    h.fetch.mockResolvedValue(unavailable("format_unsupported"));
    const setProperty = vi.spyOn(h.root.style, "setProperty");
    install(h);
    await flush();
    expect(h.fetch).toHaveBeenCalledTimes(1);
    expect(setProperty).not.toHaveBeenCalled();
    expect(wallpaperOn(h.root)).toBe(false);
  });

  it("壁纸换成处理不了的格式后撤掉旧图", async () => {
    const h = harness();
    install(h);
    await flush();
    expect(wallpaperOn(h.root)).toBe(true);
    h.fetch.mockResolvedValue(unavailable("format_unsupported"));
    h.clock.advance(BACKDROP_WALLPAPER_REFRESH_THROTTLE_MS);
    h.focus();
    await flush();
    expect(wallpaperOn(h.root)).toBe(false);
  });
});

describe("installBackdropWallpaper：不满足条件时不取图", () => {
  it.each([
    ["低图形模式（含锁定 / 待定）", { effectiveLowGraphics: true }],
    ["纯色档", { effectiveBackdropStyle: "solid" as const }],
  ])("%s", async (_name, patch) => {
    const h = harness({ readTheme: () => ({ ...baseTheme(), ...patch }) });
    install(h);
    await flush();
    expect(h.fetch).not.toHaveBeenCalled();
    expect(wallpaperOn(h.root)).toBe(false);
  });

  it.each([
    ["原生背板结果还没写", null, null],
    ["window_set_backdrop 失败", "none", "command_failed"],
    ["岛形态清掉了背板", "none", "suppressed"],
  ])("%s", async (_name, effect, reason) => {
    const h = harness();
    setOrRemove(h.root, "data-native-backdrop", effect);
    setOrRemove(h.root, "data-native-backdrop-reason", reason);
    install(h);
    await flush();
    expect(h.fetch).not.toHaveBeenCalled();
    expect(wallpaperOn(h.root)).toBe(false);
  });

  it("岛形态不取图；进岛时撤掉开关与变量，出岛先用缓存的图顶上", async () => {
    const h = harness();
    const removeProperty = vi.spyOn(h.root.style, "removeProperty");
    install(h);
    await flush();
    expect(wallpaperOn(h.root)).toBe(true);

    h.root.setAttribute("data-app-form", "island");
    await flush();
    expect(wallpaperOn(h.root)).toBe(false);
    expect(removeProperty).toHaveBeenCalledWith(BACKDROP_WALLPAPER_IMAGE_VAR);

    h.root.removeAttribute("data-app-form");
    await flush();
    // 距上次取图不到节流间隔：缓存的图立即顶上，确认壁纸有没有换的那次取图排到间隔末尾。
    expect(wallpaperOn(h.root)).toBe(true);
    expect(h.fetch).toHaveBeenCalledTimes(1);
    h.clock.advance(BACKDROP_WALLPAPER_REFRESH_THROTTLE_MS);
    await flush();
    expect(h.fetch).toHaveBeenCalledTimes(2);
  });

  it("切到低图形后撤图，排着的刷新也取消", async () => {
    const h = harness();
    install(h);
    await flush();
    h.focus();
    expect(h.clock.pending()).toBe(1);
    h.setTheme({ effectiveLowGraphics: true, effectiveBackdropStyle: "solid" });
    expect(wallpaperOn(h.root)).toBe(false);
    expect(h.clock.pending()).toBe(0);
    h.clock.advance(BACKDROP_WALLPAPER_REFRESH_THROTTLE_MS);
    h.focus();
    await flush();
    expect(h.fetch).toHaveBeenCalledTimes(1);
  });
});

describe("installBackdropWallpaper：窗口身份", () => {
  it.each([
    ["插件窗口壳页", { pluginWindowShell: true, windowLabel: "plugin-window-1-1" }],
    ["插件 Web 视图", { windowLabel: "plugin-web-1-1" }],
    ["悬浮岛窗口", { windowLabel: "island" }],
    ["非 Linux 宿主", { linuxHost: false }],
  ])("%s：不装监听、不发 IPC、不碰 DOM", async (_name, identity) => {
    const h = harness(identity);
    const setAttribute = vi.spyOn(h.root, "setAttribute");
    install(h);
    h.focus();
    await flush();
    expect(h.fetch).not.toHaveBeenCalled();
    expect(h.focusListeners.size).toBe(0);
    expect(h.themeListeners.size).toBe(0);
    expect(setAttribute).not.toHaveBeenCalled();
  });
});
