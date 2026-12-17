/**
 * 回归：左右箭头固定在舞台两侧，与图片尺寸无关。
 * 以前箭头贴着图片边缘，图片一宽一窄箭头就移动；用户在原位置连点「下一张」会点到遮罩留白，
 * 查看器随之关闭。这里按「同一位置」点击：那个位置上有可见的箭头就点箭头，没有就点到留白。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MediaViewer } from "./MediaViewer";
import { srcItem } from "./mediaSource";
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

const STAGE_WIDTH = 1000;
const STAGE_HEIGHT = 600;
/** 4 张尺寸差别很大的图：普通、宽、超宽、1×1。 */
const IMAGES = [
  { item: srcItem("data:image/png;base64,AAAA", "a.png"), width: 500, height: 300 },
  { item: srcItem("data:image/png;base64,BBBB", "b.png"), width: 2000, height: 400 },
  { item: srcItem("data:image/png;base64,CCCC", "c.png"), width: 12000, height: 80 },
  { item: srcItem("data:image/png;base64,DDDD", "d.png"), width: 1, height: 1 },
];
const ITEMS = IMAGES.map((image) => image.item);
const LAST = IMAGES.length - 1;
const CLICKS = 3;

const originalClose = useMediaViewerStore.getState().close;
const onClose = vi.fn();

function state() {
  return useMediaViewerStore.getState();
}

function loadImage(index: number) {
  const { item, width, height } = IMAGES[index];
  const img = screen.getByRole("img", { name: item.name });
  Object.defineProperty(img, "naturalWidth", { value: width, configurable: true });
  Object.defineProperty(img, "naturalHeight", { value: height, configurable: true });
  fireEvent.load(img);
}

function nextButton(): HTMLElement {
  const button = document.querySelector<HTMLElement>('[data-nav-side="next"]');
  if (!button) throw new Error("next arrow missing");
  return button;
}

/** 图片四周的留白层：点到这里算点遮罩。 */
function canvasPadding(): Element {
  const padding = screen.getByTestId("media-viewer-image").firstElementChild;
  if (!padding) throw new Error("canvas padding layer missing");
  return padding;
}

/** 在 left 这个位置完整点一次：命中可见箭头就点箭头，否则落在遮罩留白上。 */
function pressAt(left: string) {
  const arrows = Array.from(document.querySelectorAll<HTMLElement>("[data-nav-side]"));
  const hit =
    arrows.find((el) => el.style.left === left && !el.classList.contains("invisible")) ??
    canvasPadding();
  fireEvent.pointerDown(hit);
  fireEvent.pointerUp(hit);
  fireEvent.click(hit);
}

function openViewer() {
  render(<MediaViewer />);
  act(() => state().show(ITEMS, 0, "thread-1"));
  loadImage(0);
}

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(STAGE_WIDTH);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(STAGE_HEIGHT);
  act(() => originalClose());
  onClose.mockClear();
  useMediaViewerStore.setState({
    close: () => {
      onClose();
      originalClose();
    },
  });
});

afterEach(() => {
  useMediaViewerStore.setState({ close: originalClose });
  act(() => originalClose());
  vi.restoreAllMocks();
});

describe("左右箭头固定在舞台两侧", () => {
  it("4 张不同尺寸的图依次切到下一张：右箭头的 style.left 始终相同，等于舞台右侧固定位置", () => {
    openViewer();
    const fixed = nextButton().style.left;
    expect(fixed).toBe(`${mediaNavGeometry(STAGE_WIDTH).nextLeft}px`);
    for (let index = 1; index <= LAST; index += 1) {
      pressAt(fixed);
      expect(state().index).toBe(index);
      expect(nextButton().style.left).toBe(fixed);
      loadImage(index);
      expect(nextButton().style.left).toBe(fixed);
      expect(nextButton().className).not.toContain("invisible");
    }
    expect(onClose).not.toHaveBeenCalled();
  });

  it("在同一位置连续点「下一张」3 次（不等新图加载）：查看器不关闭，切到第 4 张", () => {
    openViewer();
    const fixed = nextButton().style.left;
    for (let click = 0; click < CLICKS; click += 1) pressAt(fixed);
    expect(onClose).not.toHaveBeenCalled();
    expect(state().items).toHaveLength(IMAGES.length);
    expect(state().index).toBe(LAST);
    expect(screen.getByTestId("media-viewer")).toBeInTheDocument();
    expect(nextButton()).toBeDisabled();
  });

  it("每张图加载完后在同一位置点「下一张」3 次：同样不关闭，切到第 4 张", () => {
    openViewer();
    const fixed = nextButton().style.left;
    for (let click = 0; click < CLICKS; click += 1) {
      pressAt(fixed);
      loadImage(state().index);
    }
    expect(onClose).not.toHaveBeenCalled();
    expect(state().index).toBe(LAST);
  });

  it("只有一张图：量到舞台与图片尺寸后也不渲染箭头", () => {
    render(<MediaViewer />);
    act(() => state().show([ITEMS[0]], 0, "thread-1"));
    loadImage(0);
    expect(document.querySelector("[data-nav-side]")).toBeNull();
  });
});
