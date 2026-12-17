import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { REDUCED_MOTION_QUERY } from "../../shared/ui/motion/constants";
import {
  SPLASH_LEAVE_MS,
  SPLASH_MIN_HOLD_MS,
  SPLASH_MODE,
  SPLASH_PHASE,
  SPLASH_REDUCED_FADE_MS,
  SPLASH_STATIC_FADE_MS,
  SPLASH_TIMELINE,
} from "./splashConstants";
import { SPLASH_DEV_REPLAY_GLOBAL, SPLASH_REPLAY_KIND } from "./splashDevReplay";
import { markSplashIntroStarted, resetSplashSessionForTest } from "./splashSession";
import { StartupSplashHost } from "./StartupSplashHost";

type ReplayWindow = Window & { [SPLASH_DEV_REPLAY_GLOBAL]?: (kind: unknown) => void };

function splash(): HTMLElement | null {
  return document.querySelector<HTMLElement>("[data-startup-splash]");
}

function stubReducedMotion(matches: boolean) {
  vi.spyOn(window, "matchMedia").mockImplementation(
    (query: string) =>
      ({
        matches: query === REDUCED_MOTION_QUERY && matches,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList,
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  resetSplashSessionForTest();
  stubReducedMotion(false);
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

/**
 * 没有 requestVideoFrameCallback：第一幕直接跳过，从画线走到流光。多给一帧余量。
 * 落版和最短停留要分两次推进：停留计时器在落版那次 act 结束、effect 跑完以后才排上。
 */
const FULL_TO_WAVE_MS = (SPLASH_TIMELINE.end - SPLASH_TIMELINE.lineDraw[0]) * 1000 + 32;

function advance(ms: number) {
  act(() => vi.advanceTimersByTime(ms));
}

function leaving(): boolean {
  return splash()?.hasAttribute("data-leaving") ?? false;
}

describe("StartupSplashHost", () => {
  it("就绪早于动画结束：动画走完进流光后再停 2 秒才淡出", () => {
    const { rerender } = render(<StartupSplashHost active />);
    expect(splash()?.dataset.splashMode).toBe(SPLASH_MODE.FULL);
    rerender(<StartupSplashHost active={false} />);
    expect(leaving()).toBe(false);

    advance(FULL_TO_WAVE_MS);
    expect(splash()?.dataset.splashPhase).toBe(SPLASH_PHASE.WAITING);
    expect(leaving()).toBe(false);
    advance(SPLASH_MIN_HOLD_MS - 1);
    expect(leaving()).toBe(false);
    advance(1);
    expect(leaving()).toBe(true);
    advance(SPLASH_LEAVE_MS);
    expect(splash()).toBeNull();

    rerender(<StartupSplashHost active />);
    expect(splash()?.dataset.splashMode).toBe(SPLASH_MODE.STATIC);
  });

  it("就绪晚：一直流光；就绪时已停够 2 秒就立即淡出", () => {
    const { rerender } = render(<StartupSplashHost active />);
    advance(FULL_TO_WAVE_MS);
    advance(SPLASH_MIN_HOLD_MS * 3);
    expect(splash()?.dataset.splashPhase).toBe(SPLASH_PHASE.WAITING);
    expect(leaving()).toBe(false);

    rerender(<StartupSplashHost active={false} />);
    expect(leaving()).toBe(true);
  });

  it("登录后的等待：标志淡入、流光至少 2 秒再淡出", () => {
    markSplashIntroStarted();
    const { rerender } = render(<StartupSplashHost active />);
    expect(splash()?.dataset.splashMode).toBe(SPLASH_MODE.STATIC);
    rerender(<StartupSplashHost active={false} />);

    advance(SPLASH_STATIC_FADE_MS);
    expect(splash()?.dataset.splashPhase).toBe(SPLASH_PHASE.WAITING);
    advance(SPLASH_MIN_HOLD_MS - 1);
    expect(leaving()).toBe(false);
    advance(1);
    expect(leaving()).toBe(true);
  });

  it("minHold=false：等待一结束就淡出，不等落版也不等 2 秒", () => {
    markSplashIntroStarted();
    const { rerender } = render(<StartupSplashHost active minHold={false} />);
    expect(leaving()).toBe(false);
    rerender(<StartupSplashHost active={false} minHold={false} />);
    expect(leaving()).toBe(true);
    advance(SPLASH_LEAVE_MS);
    expect(splash()).toBeNull();
  });

  it("减少动态效果：标志直接显示，也停够 2 秒", () => {
    stubReducedMotion(true);
    const { rerender } = render(<StartupSplashHost active />);
    expect(splash()?.dataset.splashMode).toBe(SPLASH_MODE.REDUCED);
    rerender(<StartupSplashHost active={false} />);

    advance(SPLASH_REDUCED_FADE_MS);
    advance(SPLASH_MIN_HOLD_MS - 1);
    expect(splash()?.dataset.splashPhase).toBe(SPLASH_PHASE.STILL);
    expect(leaving()).toBe(false);
    advance(1);
    expect(leaving()).toBe(true);
  });

  it("等待来回切换：停留中、淡出中回到等待都继续用同一个实例，不重新走动画", () => {
    const { rerender } = render(<StartupSplashHost active />);
    const first = splash();
    rerender(<StartupSplashHost active={false} />);
    advance(SPLASH_MIN_HOLD_MS);
    rerender(<StartupSplashHost active />);
    expect(splash()).toBe(first);
    expect(splash()?.dataset.splashMode).toBe(SPLASH_MODE.FULL);

    advance(FULL_TO_WAVE_MS);
    advance(SPLASH_MIN_HOLD_MS);
    rerender(<StartupSplashHost active={false} />);
    expect(leaving()).toBe(true);
    rerender(<StartupSplashHost active />);
    expect(splash()).toBe(first);
    expect(leaving()).toBe(false);
    advance(SPLASH_LEAVE_MS);
    expect(splash()).toBe(first);

    rerender(<StartupSplashHost active={false} />);
    expect(leaving()).toBe(true);
  });

  it("Ctrl+R 整页重载按登录后的等待处理：标志淡入，不重走完整动画", () => {
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([
      { type: "reload" } as unknown as PerformanceEntry,
    ]);
    render(<StartupSplashHost active />);
    expect(splash()?.dataset.splashMode).toBe(SPLASH_MODE.STATIC);
  });

  it("不在等待时不渲染", () => {
    render(<StartupSplashHost active={false} />);
    expect(splash()).toBeNull();
  });

  it("减少动态效果时直接显示标志", () => {
    stubReducedMotion(true);
    render(<StartupSplashHost active />);
    expect(splash()?.dataset.splashMode).toBe(SPLASH_MODE.REDUCED);
  });

  it("DEV 为 false 时不挂重播函数，快捷键也不触发重播", () => {
    vi.stubEnv("DEV", false);
    render(<StartupSplashHost active={false} />);
    expect((window as ReplayWindow)[SPLASH_DEV_REPLAY_GLOBAL]).toBeUndefined();

    act(() => {
      fireEvent.keyDown(window, {
        code: "Digit1",
        key: "1",
        ctrlKey: true,
        altKey: true,
        shiftKey: true,
      });
    });
    expect(splash()).toBeNull();
  });

  it("DEV 下可用全局函数和快捷键重播两段，卸载时摘掉", () => {
    vi.stubEnv("DEV", true);
    const { unmount } = render(<StartupSplashHost active={false} />);
    const replay = (window as ReplayWindow)[SPLASH_DEV_REPLAY_GLOBAL];
    expect(typeof replay).toBe("function");

    act(() => replay?.(SPLASH_REPLAY_KIND.LOGIN));
    expect(splash()?.dataset.splashMode).toBe(SPLASH_MODE.STATIC);

    act(() => {
      fireEvent.keyDown(window, {
        code: "Digit1",
        key: "1",
        ctrlKey: true,
        altKey: true,
        shiftKey: true,
      });
    });
    expect(splash()?.dataset.splashMode).toBe(SPLASH_MODE.FULL);

    act(() => {
      fireEvent.keyDown(window, { key: "Escape" });
    });
    act(() => vi.advanceTimersByTime(SPLASH_LEAVE_MS));
    expect(splash()).toBeNull();

    expect(() => replay?.("bogus")).toThrow();
    unmount();
    expect((window as ReplayWindow)[SPLASH_DEV_REPLAY_GLOBAL]).toBeUndefined();
  });
});
