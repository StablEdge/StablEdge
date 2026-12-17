import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SplashLoginGate } from "../theme/login/useSplashLoginTheme";
import { SPLASH_MODE } from "./splashConstants";
import { resetSplashSessionForTest } from "./splashSession";
import { StartupSplashHost } from "./StartupSplashHost";

const gate = vi.hoisted(() => ({ value: { pending: false, theme: null } as SplashLoginGate }));
vi.mock("../theme/login/useSplashLoginTheme", () => ({
  useSplashLoginTheme: (enabled: boolean) =>
    enabled ? gate.value : { pending: false, theme: null },
}));

function splash(): HTMLElement | null {
  return document.querySelector<HTMLElement>("[data-startup-splash]");
}

beforeEach(() => {
  vi.useFakeTimers();
  resetSplashSessionForTest();
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("StartupSplashHost 跟登录页主题", () => {
  it("等主题期间只铺底色，不起动画", () => {
    gate.value = { pending: true, theme: { background: "#102030", logoUrl: null, media: null } };
    render(<StartupSplashHost active loginTheme />);
    expect(splash()?.dataset.splashMode).toBeUndefined();
    expect(splash()?.style.backgroundColor).toBe("rgb(16, 32, 48)");
    expect(document.querySelector(".sd-splash__cell")).toBeNull();
  });

  it("只换了标志：完整动画改走静态形态，格子换成主题标志", () => {
    gate.value = {
      pending: false,
      theme: { background: null, logoUrl: "blob:logo", media: null },
    };
    render(<StartupSplashHost active loginTheme />);
    expect(splash()?.dataset.splashMode).toBe(SPLASH_MODE.STATIC);
    expect(splash()).toHaveAttribute("data-brand-logo");
    expect(document.querySelector("img.sd-splash__logo")?.getAttribute("src")).toBe("blob:logo");
  });

  it("主题自带启动画面：放主题的图片", () => {
    gate.value = {
      pending: false,
      theme: { background: "#000000", logoUrl: null, media: { url: "blob:m", video: false } },
    };
    render(<StartupSplashHost active loginTheme />);
    expect(splash()).toHaveAttribute("data-splash-themed");
    expect(document.querySelector("img.sd-splash__media")?.getAttribute("src")).toBe("blob:m");
  });

  it("不开 loginTheme 时照旧", () => {
    gate.value = { pending: true, theme: null };
    render(<StartupSplashHost active />);
    expect(splash()?.dataset.splashMode).toBe(SPLASH_MODE.FULL);
  });
});
