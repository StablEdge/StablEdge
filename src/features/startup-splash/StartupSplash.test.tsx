import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import zhShell from "../../i18n/locales/zh-CN/shell.json";
import { useThemeStore } from "../../stores/themeStore";
import { FOLD_REST_COLORS } from "../../shared/ui/foldSwallowConstants";
import {
  SPLASH_FIELD_STATE,
  SPLASH_FIRST_FRAME_TIMEOUT_MS,
  SPLASH_MODE,
  SPLASH_PHASE,
  SPLASH_REDUCED_FADE_MS,
  SPLASH_STATIC_FADE_MS,
} from "./splashConstants";
import { SPLASH_CLASS, SPLASH_DROP_REASON } from "./splashPlayer";
import { StartupSplash } from "./StartupSplash";

type FrameCb = (now: number, meta: { mediaTime: number }) => void;
const proto = HTMLMediaElement.prototype as HTMLMediaElement & {
  requestVideoFrameCallback?: (cb: FrameCb) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};
let frameCbs: FrameCb[] = [];
let cancelledFrames: number[] = [];

function root(): HTMLElement {
  const el = document.querySelector<HTMLElement>("[data-startup-splash]");
  if (!el) throw new Error("splash not rendered");
  return el;
}

function video(): HTMLVideoElement {
  const el = root().querySelector("video");
  if (!el) throw new Error("video missing");
  return el;
}

beforeEach(() => {
  vi.useFakeTimers();
  useThemeStore.setState({ mode: "dark", systemPrefersDark: true });
  frameCbs = [];
  cancelledFrames = [];
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  proto.requestVideoFrameCallback = (cb: FrameCb) => frameCbs.push(cb);
  proto.cancelVideoFrameCallback = (handle: number) => {
    cancelledFrames.push(handle);
  };
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete proto.requestVideoFrameCallback;
  delete proto.cancelVideoFrameCallback;
});

describe("StartupSplash", () => {
  it("语言包还没好时（挂在 i18n Provider 外面）读屏句空着，不念 key", () => {
    render(<StartupSplash mode={SPLASH_MODE.FULL} />);
    const status = screen.getByRole("status");
    expect(status).toHaveClass("sr-only");
    expect(status.textContent).toBe("");
  });

  it("读屏句存在且视觉隐藏，画面上没有可见文字", async () => {
    await act(() => initI18n("zh-CN"));
    render(<StartupSplash mode={SPLASH_MODE.FULL} />);
    const status = screen.getByRole("status");
    expect(status).toHaveClass("sr-only");
    expect(status).toHaveTextContent(zhShell["splash.status"]);
    for (const el of root().querySelectorAll("[aria-hidden]")) expect(el.textContent).toBe("");
  });

  it("首次启动：加载视频、进入播放；格子用折纸三色", () => {
    render(<StartupSplash mode={SPLASH_MODE.FULL} />);
    expect(root().dataset.splashPhase).toBe(SPLASH_PHASE.PLAYING);
    expect(root().dataset.splashField).toBe(SPLASH_FIELD_STATE.PLAYING);
    expect(video().getAttribute("src")).toMatch(/splash-field-.*\.mp4/);
    expect(root().style.getPropertyValue("--sd-splash-fold-left")).toBe(FOLD_REST_COLORS.dark.left);
    expect(root().querySelectorAll(".sd-splash__cell")).toHaveLength(31);
  });

  it("视频 error 时退回画线：视频层淡掉，从线条开始", () => {
    render(<StartupSplash mode={SPLASH_MODE.FULL} />);
    fireEvent.error(video());
    expect(root().dataset.splashField).toBe(SPLASH_FIELD_STATE.DROPPED);
    expect(root().dataset.splashDrop).toBe(SPLASH_DROP_REASON.ERROR);
    expect(root().dataset.splashPhase).toBe(SPLASH_PHASE.PLAYING);
  });

  it("等第一帧超过 500ms 同样从画线开始；第一帧按时到了就不退", () => {
    const { unmount } = render(<StartupSplash mode={SPLASH_MODE.FULL} />);
    act(() => vi.advanceTimersByTime(SPLASH_FIRST_FRAME_TIMEOUT_MS));
    expect(root().dataset.splashDrop).toBe(SPLASH_DROP_REASON.TIMEOUT);
    unmount();

    render(<StartupSplash mode={SPLASH_MODE.FULL} />);
    act(() => frameCbs.at(-1)?.(performance.now(), { mediaTime: 0 }));
    act(() => vi.advanceTimersByTime(SPLASH_FIRST_FRAME_TIMEOUT_MS));
    expect(root().dataset.splashDrop).not.toBe(SPLASH_DROP_REASON.TIMEOUT);
  });

  it("没有 requestVideoFrameCallback 时直接从画线开始", () => {
    delete proto.requestVideoFrameCallback;
    render(<StartupSplash mode={SPLASH_MODE.FULL} />);
    expect(root().dataset.splashDrop).toBe(SPLASH_DROP_REASON.NO_RVFC);
  });

  it("登录后的等待：不加载视频，标志淡入后进流光", () => {
    render(<StartupSplash mode={SPLASH_MODE.STATIC} />);
    expect(video().getAttribute("src")).toBeNull();
    expect(root()).toHaveClass(SPLASH_CLASS.STATIC);
    expect(root().dataset.splashPhase).toBe(SPLASH_PHASE.STILL);
    act(() => vi.advanceTimersByTime(SPLASH_STATIC_FADE_MS));
    expect(root().dataset.splashPhase).toBe(SPLASH_PHASE.WAITING);
    expect(root()).toHaveClass(SPLASH_CLASS.WAITING);
  });

  it("减少动态效果：直接显示标志（满档），不流光，不加载视频", () => {
    render(<StartupSplash mode={SPLASH_MODE.REDUCED} />);
    act(() => vi.advanceTimersByTime(SPLASH_REDUCED_FADE_MS * 10));
    expect(video().getAttribute("src")).toBeNull();
    expect(root().dataset.splashPhase).toBe(SPLASH_PHASE.STILL);
    expect(root()).not.toHaveClass(SPLASH_CLASS.WAITING);
    for (const cell of root().querySelectorAll<HTMLElement>(".sd-splash__cell")) {
      expect(cell.style.opacity).toBe("1");
    }
  });

  it("卸载时停掉视频并摘掉 src", () => {
    const { unmount } = render(<StartupSplash mode={SPLASH_MODE.FULL} />);
    const v = video();
    unmount();
    expect(v.getAttribute("src")).toBeNull();
    expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled();
  });

  it("卸载时撤掉还挂着的视频帧回调（视频停了就等不到新帧，空闲时会每帧空转）", () => {
    const { unmount } = render(<StartupSplash mode={SPLASH_MODE.FULL} />);
    act(() => frameCbs.at(-1)?.(performance.now(), { mediaTime: 0 }));
    const pending = frameCbs.length;
    unmount();
    expect(cancelledFrames).toEqual([pending]);
  });

  it("退回画线时撤掉视频帧回调，卸载时不再重复撤", () => {
    render(<StartupSplash mode={SPLASH_MODE.FULL} />);
    fireEvent.error(video());
    expect(cancelledFrames).toEqual([frameCbs.length]);
    cleanup();
    expect(cancelledFrames).toHaveLength(1);
  });

  it("浅色主题标记 data-tone=light，格子换浅色折纸色", () => {
    useThemeStore.setState({ mode: "light", systemPrefersDark: false });
    render(<StartupSplash mode={SPLASH_MODE.STATIC} />);
    expect(root().dataset.tone).toBe("light");
    expect(root().style.getPropertyValue("--sd-splash-fold-right")).toBe(
      FOLD_REST_COLORS.light.right,
    );
  });
});
