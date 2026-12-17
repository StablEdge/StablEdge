/**
 * 查看态版式：工具栏是舞台之外的独立一行，不随图片尺寸 / 切图移动；
 * 根节点从标题栏下方开始；左右箭头按 pointermove 坐标显隐、不加覆盖层。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import {
  TITLEBAR_HEIGHT_CLASS,
  TITLEBAR_OFFSET_TOP_CLASS,
} from "../../../components/chrome/titlebarLayout";
import { MEDIA_VIEWER_ROOT_CLASS, MediaViewer } from "./MediaViewer";
import { srcItem } from "./mediaSource";
import { MEDIA_HOVER_NONE_QUERY, MEDIA_TOOLBAR_PLACEMENT } from "./mediaViewerConstants";
import { useMediaViewerStore } from "./mediaViewerStore";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh-CN" } }),
}));
vi.mock("../../../i18n", () => ({ i18n: { t: (key: string) => key } }));
vi.mock("../../../platform/log", () => ({ logger: { warn: vi.fn(), info: vi.fn() } }));
vi.mock("./useVideoBlobUrl", () => ({
  useVideoBlobUrl: () => ({ status: "loading", size: null }),
}));

const A = srcItem("data:image/png;base64,AAAA", "a.png");
const B = srcItem("data:image/png;base64,BBBB", "b.png");
const C = srcItem("data:image/png;base64,CCCC", "c.png");
const STAGE_WIDTH = 1000;
const STAGE_HEIGHT = 600;

function state() {
  return useMediaViewerStore.getState();
}

function openViewer(index = 1) {
  render(<MediaViewer />);
  act(() => state().show([A, B, C], index, "thread-1"));
}

/** 模拟图片解码完成：给 `<img>` 写上原图尺寸后触发 load。 */
function loadImage(name: string, width: number, height: number) {
  const img = screen.getByRole("img", { name });
  Object.defineProperty(img, "naturalWidth", { value: width, configurable: true });
  Object.defineProperty(img, "naturalHeight", { value: height, configurable: true });
  fireEvent.load(img);
}

function toolbar() {
  return screen.getByTestId("media-viewer-toolbar");
}

function snapshot() {
  const bar = toolbar();
  const row = screen.getByTestId("media-toolbar-row");
  return {
    bar,
    row,
    barClass: bar.className,
    rowClass: row.className,
    barStyle: bar.getAttribute("style"),
    rowStyle: row.getAttribute("style"),
    rowParent: row.parentElement,
  };
}

function areaWithRect() {
  const area = screen.getByTestId("media-viewer-image-area");
  area.getBoundingClientRect = () => new DOMRect(0, 0, STAGE_WIDTH, STAGE_HEIGHT);
  return area;
}

function navButton(side: "prev" | "next") {
  return screen.getByRole("button", { name: `mediaViewer.${side}` });
}

beforeEach(() => {
  act(() => state().close());
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("MediaViewer 工具栏固定位置", () => {
  it("根节点从标题栏下方开始，用的是标题栏常量", () => {
    openViewer();
    const root = screen.getByTestId("media-viewer");
    expect(root.className).toBe(MEDIA_VIEWER_ROOT_CLASS);
    expect(root.classList).toContain(TITLEBAR_OFFSET_TOP_CLASS);
    expect(root.classList).not.toContain("inset-0");
    // 偏移与标题栏高度同值（top-9 ↔ h-9）。
    expect(TITLEBAR_OFFSET_TOP_CLASS.replace("top-", "")).toBe(
      TITLEBAR_HEIGHT_CLASS.replace("h-", ""),
    );
  });

  it("默认工具栏在底部：文件名行 → 舞台 → 工具栏行", () => {
    expect(MEDIA_TOOLBAR_PLACEMENT).toBe("bottom");
    openViewer();
    const rows = Array.from(screen.getByTestId("media-viewer").children).map((el) =>
      el.getAttribute("data-testid"),
    );
    expect(rows.slice(0, 3)).toEqual([
      "media-viewer-title",
      "media-viewer-stage",
      "media-toolbar-row",
    ]);
  });

  it("极宽 / 极高 / 小图与切图前后：工具栏是同一节点，在舞台之外，class 与定位不变", () => {
    openViewer(0);
    const before = snapshot();
    const cases: [string, number, number][] = [
      ["a.png", 8000, 200],
      ["a.png", 200, 8000],
      ["a.png", 16, 16],
    ];
    for (const [name, width, height] of cases) {
      loadImage(name, width, height);
      expect(snapshot()).toEqual(before);
    }
    act(() => state().next());
    loadImage("b.png", 4000, 100);
    expect(snapshot()).toEqual(before);
    act(() => state().next());
    loadImage("c.png", 12, 3000);
    expect(snapshot()).toEqual(before);

    const bar = toolbar();
    expect(screen.getByTestId("media-viewer-stage").contains(bar)).toBe(false);
    expect(screen.getByTestId("media-viewer-image-area").contains(bar)).toBe(false);
    expect(before.rowParent).toBe(screen.getByTestId("media-viewer"));
    expect(before.barStyle).toBeNull();
    expect(before.rowStyle).toBeNull();
  });

  it("缩放 / 旋转组渲染在工具栏里，舞台里没有浮条", () => {
    openViewer();
    expect(toolbar().querySelector('[data-zoom-pan-toolbar="inline"]')).not.toBeNull();
    const stage = screen.getByTestId("media-viewer-stage");
    expect(stage.querySelector("[data-zoom-pan-toolbar]")).toBeNull();
    const before = toolbar().className;
    fireEvent.click(screen.getByRole("button", { name: "preview.zoomIn" }));
    fireEvent.click(screen.getByRole("button", { name: "preview.rotateRight" }));
    expect(toolbar().className).toBe(before);
  });

  it("文件名行只放文字：文件名、尺寸、第几张，没有按钮", () => {
    openViewer();
    loadImage("b.png", 1920, 1080);
    const title = screen.getByTestId("media-viewer-title");
    expect(title.querySelector("button")).toBeNull();
    expect(title.textContent).toContain("b.png");
    expect(title.textContent).toContain("1920 × 1080");
    expect(title.textContent).toContain("mediaViewer.count");
  });

  it("关闭按钮在工具栏最右侧", () => {
    openViewer();
    const buttons = toolbar().querySelectorAll("button");
    expect(buttons[buttons.length - 1]).toHaveAccessibleName("chat:mediaViewer.close");
  });
});

describe("MediaViewer 左右箭头", () => {
  it("多张时常驻低调显示、可点；pointermove 进入左右热区时加强，离开后回到常驻", () => {
    openViewer();
    const area = areaWithRect();
    for (const side of ["prev", "next"] as const) {
      expect(navButton(side).dataset.visibility).toBe("resident");
      expect(navButton(side).className).not.toContain("pointer-events-none");
      expect(navButton(side).className).not.toContain("opacity-0");
    }

    fireEvent.pointerMove(area, { clientX: 40, clientY: 300 });
    expect(navButton("prev").dataset.visibility).toBe("shown");
    expect(navButton("next").dataset.visibility).toBe("resident");

    fireEvent.pointerMove(area, { clientX: 960, clientY: 300 });
    expect(navButton("prev").dataset.visibility).toBe("resident");
    expect(navButton("next").dataset.visibility).toBe("shown");

    fireEvent.pointerMove(area, { clientX: 500, clientY: 300 });
    expect(navButton("next").dataset.visibility).toBe("resident");

    fireEvent.pointerMove(area, { clientX: 960, clientY: 300 });
    fireEvent.pointerLeave(area);
    expect(navButton("next").dataset.visibility).toBe("resident");
  });

  it("热区里点到图片外的留白：同步关闭", () => {
    openViewer();
    const area = areaWithRect();
    fireEvent.pointerMove(area, { clientX: 40, clientY: 300 });
    const padding = screen.getByTestId("media-viewer-image").firstElementChild;
    if (!padding) throw new Error("canvas padding layer missing");
    fireEvent.pointerDown(padding);
    fireEvent.click(padding);
    expect(state().items).toHaveLength(0);
  });

  it("点箭头只切图，不关闭", () => {
    openViewer();
    fireEvent.pointerMove(areaWithRect(), { clientX: 960, clientY: 300 });
    const next = navButton("next");
    fireEvent.pointerDown(next);
    fireEvent.click(next);
    expect(state().index).toBe(2);
    expect(state().items).toHaveLength(3);
  });

  it("不悬停直接点箭头就能切图；首尾置灰", () => {
    openViewer(0);
    expect(navButton("prev")).toBeDisabled();
    fireEvent.click(navButton("next"));
    expect(state().index).toBe(1);
    fireEvent.click(navButton("prev"));
    expect(state().index).toBe(0);
  });

  it("hover: none 时箭头直接以加强态显示", () => {
    const original = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      ...original(query),
      matches: query === MEDIA_HOVER_NONE_QUERY,
    })) as typeof window.matchMedia;
    try {
      openViewer();
      expect(navButton("prev").dataset.visibility).toBe("shown");
      expect(navButton("next").dataset.visibility).toBe("shown");
    } finally {
      window.matchMedia = original;
    }
  });

  it("单张图时不显示箭头，也不显示计数", () => {
    render(<MediaViewer />);
    act(() => state().show([A], 0, "thread-1"));
    expect(screen.queryByRole("button", { name: "mediaViewer.prev" })).toBeNull();
    expect(screen.queryByRole("button", { name: "mediaViewer.next" })).toBeNull();
    expect(screen.getByTestId("media-viewer-title").textContent).not.toContain("mediaViewer.count");
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(state().index).toBe(0);
  });

  it("键盘 ←/→ 照常切图", () => {
    openViewer();
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(state().index).toBe(2);
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    expect(state().index).toBe(1);
  });
});
