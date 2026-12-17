/**
 * 工具栏位置：小图时贴在图片下缘之下（间距是工具栏行的 `pt-4`），图片超高 / 放大后
 * 退回底部固定位置；底部留白与箭头边距都来自具名常量。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MediaViewer } from "./MediaViewer";
import { srcItem } from "./mediaSource";
import {
  MEDIA_NAV_BUTTON_PX,
  MEDIA_NAV_EDGE_PX,
  MEDIA_NAV_VIEWPORT_GAP_PX,
  MEDIA_STAGE_SIDE_PADDING_PX,
} from "./mediaViewerConstants";
import {
  MEDIA_STAGE_CLASS,
  MEDIA_TOOLBAR_ROW_PADDING_CLASS,
  mediaNavGeometry,
  mediaToolbarLiftPx,
  mediaToolbarRowClass,
} from "./mediaViewerLayout";
import { useMediaViewerStore } from "./mediaViewerStore";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh-CN" } }),
}));
vi.mock("../../../i18n", () => ({ i18n: { t: (key: string) => key } }));
vi.mock("../../../platform/log", () => ({ logger: { warn: vi.fn(), info: vi.fn() } }));
vi.mock("./useVideoBlobUrl", () => ({
  useVideoBlobUrl: () => ({ status: "loading", size: null }),
}));

const STAGE_WIDTH = 1000;
const STAGE_HEIGHT = 600;
const A = srcItem("data:image/png;base64,AAAA", "a.png");
const B = srcItem("data:image/png;base64,BBBB", "b.png");

function state() {
  return useMediaViewerStore.getState();
}

function loadImage(name: string, width: number, height: number) {
  const img = screen.getByRole("img", { name });
  Object.defineProperty(img, "naturalWidth", { value: width, configurable: true });
  Object.defineProperty(img, "naturalHeight", { value: height, configurable: true });
  fireEvent.load(img);
}

function row() {
  return screen.getByTestId("media-toolbar-row");
}

function lift(): number {
  return Number(row().dataset.toolbarLift);
}

beforeEach(() => {
  // jsdom 不做布局：让画布 frame 量到固定的舞台尺寸。
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(STAGE_WIDTH);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(STAGE_HEIGHT);
  act(() => state().close());
});

afterEach(() => {
  act(() => state().close());
  vi.restoreAllMocks();
});

describe("工具栏跟随图片", () => {
  it("小图：工具栏上移到图片下缘之下，水平与舞台同为居中", () => {
    render(<MediaViewer />);
    act(() => state().show([A, B], 0, "thread-1"));
    loadImage("a.png", 400, 200);
    // 舞台 600 高、图片 200 高居中 → 下方空白 200，工具栏上移 200。
    expect(lift()).toBe(mediaToolbarLiftPx(STAGE_HEIGHT, 200));
    expect(lift()).toBe(200);
    expect(row().style.transform).toBe("translateY(-200px)");
    expect(row().className).toBe(mediaToolbarRowClass("bottom"));
    expect(row().className).toContain("justify-center");
  });

  it("超高 / 放大后：工具栏退回底部固定位置；缩回适应窗口后再贴回图片", () => {
    render(<MediaViewer />);
    act(() => state().show([A, B], 0, "thread-1"));
    loadImage("a.png", 200, 8000);
    const fitted = lift();
    expect(fitted).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "preview.zoomIn" }));
    expect(lift()).toBe(0);
    expect(row().style.transform).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "preview.zoomOut" }));
    expect(lift()).toBe(fitted);
  });

  it("旋转后重新计算：横图转成竖图，下方空白变小", () => {
    render(<MediaViewer />);
    act(() => state().show([A], 0, "thread-1"));
    loadImage("a.png", 400, 200);
    expect(lift()).toBe(200);
    fireEvent.click(screen.getByRole("button", { name: "preview.rotateRight" }));
    expect(lift()).toBe(mediaToolbarLiftPx(STAGE_HEIGHT, 400));
  });

  it("切图后新图尺寸未知前保留原位置，不先掉到底再弹回", () => {
    render(<MediaViewer />);
    act(() => state().show([A, B], 0, "thread-1"));
    loadImage("a.png", 400, 200);
    act(() => state().next());
    expect(lift()).toBe(200);
    loadImage("b.png", 400, 300);
    expect(lift()).toBe(150);
  });
});

describe("间距常量", () => {
  it("工具栏行的上下留白来自具名常量：离图片 16px、离窗口底边 24px", () => {
    expect(MEDIA_TOOLBAR_ROW_PADDING_CLASS.bottom).toBe("pt-4 pb-6");
    expect(mediaToolbarRowClass("bottom")).toContain(MEDIA_TOOLBAR_ROW_PADDING_CLASS.bottom);
    expect(mediaToolbarRowClass("top")).toContain(MEDIA_TOOLBAR_ROW_PADDING_CLASS.top);
  });

  it("箭头离窗口左右边至少 24px（舞台 px-4 + 箭头边距）", () => {
    expect(MEDIA_STAGE_CLASS).toContain("px-4");
    expect(MEDIA_STAGE_SIDE_PADDING_PX + MEDIA_NAV_EDGE_PX).toBe(MEDIA_NAV_VIEWPORT_GAP_PX);
    const wide = mediaNavGeometry(STAGE_WIDTH);
    expect(wide.prevLeft).toBe(MEDIA_NAV_EDGE_PX);
    expect(wide.nextLeft + MEDIA_NAV_BUTTON_PX).toBe(STAGE_WIDTH - MEDIA_NAV_EDGE_PX);
  });

  it("舞台没量到尺寸或图片尺寸未知时不移动；超高时为 0", () => {
    expect(mediaToolbarLiftPx(0, 100)).toBe(0);
    expect(mediaToolbarLiftPx(600, null)).toBe(0);
    expect(mediaToolbarLiftPx(600, 600)).toBe(0);
    expect(mediaToolbarLiftPx(600, 900)).toBe(0);
    expect(mediaToolbarLiftPx(600, 199.4)).toBe(200);
  });
});
