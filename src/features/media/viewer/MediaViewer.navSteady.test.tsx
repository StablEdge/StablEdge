/**
 * 切图时左右箭头始终在舞台两侧的固定位置：新图尺寸未知前沿用上一张回报的位置，不闪、不动；
 * 第一次打开、还没有任何位置时箭头不可见；加载中占位也留在上一张的位置。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MediaViewer } from "./MediaViewer";
import { pathItem, srcItem } from "./mediaSource";
import { mediaNavGeometry } from "./mediaViewerLayout";
import { useMediaViewerStore } from "./mediaViewerStore";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh-CN" } }),
}));
vi.mock("../../../i18n", () => ({ i18n: { t: (key: string) => key } }));
vi.mock("../../../platform/log", () => ({ logger: { warn: vi.fn(), info: vi.fn() } }));
vi.mock("./useVideoBlobUrl", () => ({
  useVideoBlobUrl: () => ({ status: "loading", size: null }),
}));
vi.mock("./mediaActions", async (importActual) => ({
  ...(await importActual<typeof import("./mediaActions")>()),
  // 路径图片一直停在加载中。
  loadMediaSrc: () => new Promise<string>(() => undefined),
}));

const STAGE_WIDTH = 1000;
const STAGE_HEIGHT = 600;
const A = srcItem("data:image/png;base64,AAAA", "a.png");
const B = srcItem("data:image/png;base64,BBBB", "b.png");
const P = pathItem("C:/pics/slow.png", "image");

function state() {
  return useMediaViewerStore.getState();
}

function loadImage(name: string, width: number, height: number) {
  const img = screen.getByRole("img", { name });
  Object.defineProperty(img, "naturalWidth", { value: width, configurable: true });
  Object.defineProperty(img, "naturalHeight", { value: height, configurable: true });
  fireEvent.load(img);
}

function nav(side: "prev" | "next") {
  return screen.getByRole("button", { name: `mediaViewer.${side}` });
}

function lefts() {
  return { prev: nav("prev").style.left, next: nav("next").style.left };
}

/** 箭头在舞台两侧的固定位置（只由舞台宽度决定）。 */
const EDGE = mediaNavGeometry(STAGE_WIDTH);

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(STAGE_WIDTH);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(STAGE_HEIGHT);
  act(() => state().close());
});

afterEach(() => {
  act(() => state().close());
  vi.restoreAllMocks();
});

describe("切图时箭头位置", () => {
  it("切图时箭头始终在舞台两侧固定位置：新图尺寸未知时沿用，量到新尺寸后也不变", () => {
    render(<MediaViewer />);
    act(() => state().show([A, B], 0, "thread-1"));
    loadImage("a.png", 400, 200);
    const before = lefts();
    expect(before.prev).toBe(`${EDGE.prevLeft}px`);
    expect(before.next).toBe(`${EDGE.nextLeft}px`);

    act(() => state().next());
    expect(lefts()).toEqual(before);
    expect(nav("prev").className).not.toContain("invisible");

    loadImage("b.png", 200, 200);
    const after = lefts();
    expect(after).toEqual(before);
    expect(after.prev).toBe(`${EDGE.prevLeft}px`);
    expect(after.next).toBe(`${EDGE.nextLeft}px`);
  });

  it("第一次打开、没有上一次位置：尺寸未知前箭头不可见，量到后出现", () => {
    render(<MediaViewer />);
    act(() => state().show([A, B], 0, "thread-1"));
    for (const side of ["prev", "next"] as const) {
      expect(nav(side).className).toContain("invisible");
      expect(nav(side).style.left).toBe("");
    }
    loadImage("a.png", 400, 200);
    expect(nav("next").className).not.toContain("invisible");
    expect(nav("next").style.left).not.toBe("");
  });

  it("关闭后重开：不沿用上次会话的位置", () => {
    render(<MediaViewer />);
    act(() => state().show([A, B], 0, "thread-1"));
    loadImage("a.png", 400, 200);
    act(() => state().close());
    act(() => state().show([A, B], 0, "thread-1"));
    expect(nav("prev").className).toContain("invisible");
  });

  it("加载中占位：箭头留在上一张的位置，仍可切回", () => {
    render(<MediaViewer />);
    act(() => state().show([A, P], 0, "thread-1"));
    loadImage("a.png", 400, 200);
    const before = lefts();
    act(() => state().next());
    expect(screen.queryByRole("img", { name: "slow.png" })).toBeNull();
    expect(lefts()).toEqual(before);
    expect(nav("next")).toBeDisabled();
    fireEvent.click(nav("prev"));
    expect(state().index).toBe(0);
  });

  it("加载中占位、没有上一次位置：不渲染箭头", () => {
    render(<MediaViewer />);
    act(() => state().show([P, A], 0, "thread-1"));
    expect(screen.queryByRole("button", { name: "mediaViewer.next" })).toBeNull();
  });
});
