import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StorageUpgradeGate } from "../../features/diagnostics/storage-upgrade/StorageUpgradeGate";
import {
  SPLASH_DEMAND,
  resetSplashDemandForTest,
  useSplashDemand,
} from "../../features/startup-splash/splashDemand";
import {
  SPLASH_LEAVE_MS,
  SPLASH_MIN_HOLD_MS,
  SPLASH_MODE,
  SPLASH_STATIC_FADE_MS,
} from "../../features/startup-splash/splashConstants";
import { resetSplashSessionForTest } from "../../features/startup-splash/splashSession";
import { AppSplashLayer } from "./AppSplashLayer";

const probe = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("../../api/diagnostics", () => ({ getStorageUpgradeProgress: probe.get }));

/** 代替主壳：只登记「主壳在等」，等待结束后渲染主界面占位。 */
function FakeShell({ waiting }: { waiting: boolean }) {
  useSplashDemand(SPLASH_DEMAND.SHELL, waiting);
  return waiting ? null : <main>app</main>;
}

function splash(): HTMLElement | null {
  return document.querySelector<HTMLElement>("[data-startup-splash]");
}

/** 过程中任何时刻都不许出现转圈（animate-spin 类、lucide 的 Loader2）。 */
function expectNoSpinner() {
  expect(document.querySelector(".animate-spin")).toBeNull();
  expect(document.querySelector(".lucide-loader-circle, .lucide-loader2")).toBeNull();
}

function Tree({ shellWaiting }: { shellWaiting: boolean }) {
  return (
    <>
      <StorageUpgradeGate>
        <FakeShell waiting={shellWaiting} />
      </StorageUpgradeGate>
      <AppSplashLayer />
    </>
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  resetSplashSessionForTest();
  resetSplashDemandForTest();
  vi.spyOn(performance, "getEntriesByType").mockReturnValue([
    { type: "reload" } as unknown as PerformanceEntry,
  ]);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Ctrl+R 刷新（已登录、会话已有记录）", () => {
  it("升级闸门 → 主壳等待 → 主界面全程同一个加载画面，登录后形态，没有转圈", async () => {
    let resolveProbe: (value: null) => void = () => {};
    probe.get.mockReturnValue(new Promise<null>((resolve) => (resolveProbe = resolve)));
    const { rerender } = render(<Tree shellWaiting />);

    // 第一次探测还没回来：以前这里是 StorageUpgradeGate 的整页转圈。
    expectNoSpinner();
    const first = splash();
    expect(first?.dataset.splashMode).toBe(SPLASH_MODE.STATIC);

    await act(async () => resolveProbe(null));
    expectNoSpinner();
    expect(splash()).toBe(first);

    act(() => vi.advanceTimersByTime(SPLASH_STATIC_FADE_MS));
    rerender(<Tree shellWaiting={false} />);
    expect(screen.getByText("app")).toBeTruthy();
    expect(splash()).toBe(first);
    expect(splash()).not.toHaveAttribute("data-leaving");

    act(() => vi.advanceTimersByTime(SPLASH_MIN_HOLD_MS));
    expect(splash()).toHaveAttribute("data-leaving");
    act(() => vi.advanceTimersByTime(SPLASH_LEAVE_MS));
    expect(splash()).toBeNull();
    expectNoSpinner();
  });
});
