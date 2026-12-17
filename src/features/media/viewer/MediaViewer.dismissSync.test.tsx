/**
 * 遮罩单击必须在同一次点击里同步关闭：不经 setTimeout、动画回调或防抖。
 * 断言紧跟在事件之后，不用 waitFor；假定时器不推进，任何延后关闭都会让断言失败。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MediaViewer } from "./MediaViewer";
import { srcItem } from "./mediaSource";
import { useMediaViewerStore } from "./mediaViewerStore";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh-CN" } }),
}));
vi.mock("../../../i18n", () => ({ i18n: { t: (key: string) => key } }));
vi.mock("../../../platform/log", () => ({ logger: { warn: vi.fn(), info: vi.fn() } }));
vi.mock("./useVideoBlobUrl", () => ({
  useVideoBlobUrl: () => ({ status: "loading", size: null }),
}));

const LEFT_BUTTON = 0;
const A = srcItem("data:image/png;base64,AAAA", "a.png");
const B = srcItem("data:image/png;base64,BBBB", "b.png");

function state() {
  return useMediaViewerStore.getState();
}

function canvasPadding() {
  const padding = screen.getByTestId("media-viewer-image").firstElementChild;
  if (!padding) throw new Error("canvas padding layer missing");
  return padding;
}

describe("MediaViewer 遮罩单击同步关闭", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    act(() => state().close());
    render(<MediaViewer />);
    act(() => state().show([A, B], 0, "thread-1"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("留白处单击一次：click 返回时 store 已关闭、DOM 已卸载", () => {
    const padding = canvasPadding();
    fireEvent.pointerDown(padding, { button: LEFT_BUTTON });
    expect(state().items).toHaveLength(2);
    fireEvent.pointerUp(padding, { button: LEFT_BUTTON });
    fireEvent.click(padding, { button: LEFT_BUTTON });
    expect(state().items).toHaveLength(0);
    expect(screen.queryByTestId("media-viewer")).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("左键按下留白不抢占指针（只有中键平移才 setPointerCapture），click 目标仍是留白层", () => {
    const viewport = screen.getByTestId("media-viewer-image");
    const capture = vi.fn();
    Object.defineProperty(viewport, "setPointerCapture", { value: capture, configurable: true });
    const padding = canvasPadding();
    fireEvent.pointerDown(padding, { button: LEFT_BUTTON, pointerId: 1 });
    expect(capture).not.toHaveBeenCalled();
    fireEvent.click(padding, { button: LEFT_BUTTON });
    expect(state().items).toHaveLength(0);
  });
});
