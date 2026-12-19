// @vitest-environment jsdom
// 壁纸垫底控制器：不传环境时的默认接线（真实 themeStore、`document.documentElement`、宿主判定）。
// 注入环境的用例见 controller.test.ts、controller.refresh.test.ts。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BackdropWallpaper } from "../../platform/backdropWallpaper";

const mocks = vi.hoisted(() => ({
  isLinuxHost: vi.fn(() => true),
  fetchBackdropWallpaper: vi.fn<() => Promise<BackdropWallpaper>>(),
}));
vi.mock("../../platform/hostPlatform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/hostPlatform")>()),
  isLinuxHost: mocks.isLinuxHost,
}));
vi.mock("../../platform/backdropWallpaper", () => ({
  fetchBackdropWallpaper: mocks.fetchBackdropWallpaper,
}));

import { LOW_GRAPHICS_LOCK } from "../../shared/theme/constants";
import { useThemeStore } from "../../stores/themeStore";
import { BACKDROP_WALLPAPER_ATTR } from "./constants";
import { installBackdropWallpaper } from "./controller";
import { disposeInstalled, flush, ready, track } from "./controllerTestHarness";

beforeEach(() => {
  mocks.isLinuxHost.mockReset().mockReturnValue(true);
  mocks.fetchBackdropWallpaper.mockReset().mockResolvedValue(ready());
  const store = useThemeStore.getState();
  store._setLowGraphicsLock(LOW_GRAPHICS_LOCK.NONE);
  store.setLowGraphics(false);
  store.setBackdropStyle("soft");
});

afterEach(() => {
  disposeInstalled();
  const root = document.documentElement;
  root.removeAttribute("data-native-backdrop");
  root.removeAttribute("data-native-backdrop-reason");
});

describe("installBackdropWallpaper：默认环境", () => {
  it("非 Linux 宿主上什么都不做", async () => {
    mocks.isLinuxHost.mockReturnValue(false);
    const root = document.documentElement;
    root.setAttribute("data-native-backdrop", "none");
    root.setAttribute("data-native-backdrop-reason", "unsupported");
    track(installBackdropWallpaper());
    await flush();
    expect(mocks.fetchBackdropWallpaper).not.toHaveBeenCalled();
    expect(root.hasAttribute(BACKDROP_WALLPAPER_ATTR)).toBe(false);
  });

  it("真实 themeStore：低图形待定时不取图，解除后才取", async () => {
    const root = document.documentElement;
    root.setAttribute("data-native-backdrop", "none");
    root.setAttribute("data-native-backdrop-reason", "unsupported");
    useThemeStore.getState()._setLowGraphicsLock(LOW_GRAPHICS_LOCK.PENDING);
    track(installBackdropWallpaper());
    await flush();
    expect(mocks.fetchBackdropWallpaper).not.toHaveBeenCalled();

    useThemeStore.getState()._setLowGraphicsLock(LOW_GRAPHICS_LOCK.LOCKED);
    await flush();
    expect(mocks.fetchBackdropWallpaper).not.toHaveBeenCalled();

    useThemeStore.getState()._setLowGraphicsLock(LOW_GRAPHICS_LOCK.NONE);
    await flush();
    expect(mocks.fetchBackdropWallpaper).toHaveBeenCalledTimes(1);
    expect(root.getAttribute(BACKDROP_WALLPAPER_ATTR)).toBe("on");

    useThemeStore.getState().setLowGraphics(true);
    await flush();
    expect(root.hasAttribute(BACKDROP_WALLPAPER_ATTR)).toBe(false);
  });
});
