// @vitest-environment jsdom
// 壁纸垫底控制器：节流刷新、取图失败、卸载。上图和判定条件见 controller.test.ts。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BackdropWallpaper } from "../../platform/backdropWallpaper";

const mocks = vi.hoisted(() => ({ warn: vi.fn() }));
vi.mock("../../platform/log", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../platform/log")>();
  return { ...actual, logger: { ...actual.logger, warn: mocks.warn } };
});

import { BACKDROP_WALLPAPER_REFRESH_THROTTLE_MS } from "./constants";
import {
  disposeInstalled,
  flush,
  harness,
  install,
  ready,
  wallpaperOn,
} from "./controllerTestHarness";

beforeEach(() => {
  mocks.warn.mockReset();
});

afterEach(() => {
  disposeInstalled();
});

describe("installBackdropWallpaper：刷新", () => {
  it("聚焦刷新节流：间隔内多次聚焦合并成间隔末尾的一次", async () => {
    const h = harness();
    install(h);
    await flush();
    h.clock.advance(100);
    h.focus();
    h.focus();
    h.focus();
    await flush();
    expect(h.fetch).toHaveBeenCalledTimes(1);
    expect(h.clock.pending()).toBe(1);
    h.clock.advance(BACKDROP_WALLPAPER_REFRESH_THROTTLE_MS - 100);
    await flush();
    expect(h.fetch).toHaveBeenCalledTimes(2);
    expect(h.clock.pending()).toBe(0);
  });

  it("取图在途时再来的请求，合并成完成后（按节流）补的一次", async () => {
    let resolveFirst: (value: BackdropWallpaper) => void = () => {};
    const h = harness();
    h.fetch.mockReturnValueOnce(
      new Promise<BackdropWallpaper>((resolve) => {
        resolveFirst = resolve;
      }),
    );
    install(h);
    h.focus();
    h.focus();
    expect(h.fetch).toHaveBeenCalledTimes(1);
    resolveFirst(ready());
    await flush();
    expect(h.fetch).toHaveBeenCalledTimes(1);
    h.clock.advance(BACKDROP_WALLPAPER_REFRESH_THROTTLE_MS);
    await flush();
    expect(h.fetch).toHaveBeenCalledTimes(2);
  });

  it("系统明暗切换时刷新（宿主按 color-scheme 换亮 / 暗壁纸）", async () => {
    const h = harness();
    install(h);
    await flush();
    h.clock.advance(BACKDROP_WALLPAPER_REFRESH_THROTTLE_MS);
    h.setTheme({ systemPrefersDark: true });
    await flush();
    expect(h.fetch).toHaveBeenCalledTimes(2);
  });

  it("IPC 失败记一次 warn 并撤图；连续失败不重复记", async () => {
    const h = harness();
    install(h);
    await flush();
    expect(wallpaperOn(h.root)).toBe(true);
    h.fetch.mockRejectedValue(new Error("ipc down"));
    for (let i = 0; i < 2; i += 1) {
      h.clock.advance(BACKDROP_WALLPAPER_REFRESH_THROTTLE_MS);
      h.focus();
      await flush();
    }
    expect(wallpaperOn(h.root)).toBe(false);
    expect(mocks.warn).toHaveBeenCalledTimes(1);
  });

  it("IPC 同步抛错时同样按失败处理", async () => {
    const h = harness({
      fetchWallpaper: () => {
        throw new Error("not in tauri");
      },
    });
    install(h);
    await flush();
    expect(wallpaperOn(h.root)).toBe(false);
    expect(mocks.warn).toHaveBeenCalledTimes(1);
  });

  it("卸载后撤图、退订，在途结果与到期定时器都不再生效", async () => {
    const h = harness();
    const dispose = install(h);
    await flush();
    h.focus();
    dispose();
    expect(wallpaperOn(h.root)).toBe(false);
    expect(h.focusListeners.size).toBe(0);
    expect(h.themeListeners.size).toBe(0);
    expect(h.clock.pending()).toBe(0);
    h.root.setAttribute("data-app-form", "workspace");
    h.clock.advance(BACKDROP_WALLPAPER_REFRESH_THROTTLE_MS);
    await flush();
    expect(h.fetch).toHaveBeenCalledTimes(1);
    expect(wallpaperOn(h.root)).toBe(false);
  });
});
