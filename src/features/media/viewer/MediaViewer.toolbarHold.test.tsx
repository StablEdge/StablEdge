/**
 * 0088：指针停在工具栏上连点缩放时，工具栏不跟着图片挪走，每一下都点在按钮上；
 * 指针离开后再贴回图片下缘。缩到下限按钮置灰，放大仍可用；「适应窗口」每次都居中。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MediaViewer } from "./MediaViewer";
import { srcItem } from "./mediaSource";
import { useMediaViewerStore } from "./mediaViewerStore";
import { MIN_ZOOM, ZOOM_BUTTON_FACTOR } from "../zoom-pan/zoomPanMath";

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

function state() {
  return useMediaViewerStore.getState();
}

function loadImage(width: number, height: number) {
  const img = screen.getByRole("img", { name: "a.png" });
  Object.defineProperty(img, "naturalWidth", { value: width, configurable: true });
  Object.defineProperty(img, "naturalHeight", { value: height, configurable: true });
  fireEvent.load(img);
}

const row = () => screen.getByTestId("media-toolbar-row");
const lift = () => Number(row().dataset.toolbarLift);
const zoomOut = () => screen.getByRole("button", { name: "preview.zoomOut" });
const zoomIn = () => screen.getByRole("button", { name: "preview.zoomIn" });
const percent = () => screen.getByText(/^\d+%$/).textContent;

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(STAGE_WIDTH);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(STAGE_HEIGHT);
  act(() => state().close());
});

afterEach(() => {
  act(() => state().close());
  vi.restoreAllMocks();
});

describe("指针在工具栏上时工具栏不动（0088）", () => {
  it("连点缩小：每一下都生效，工具栏停在原位；离开后贴回图片下缘", () => {
    render(<MediaViewer />);
    act(() => state().show([A], 0, "thread-1"));
    loadImage(400, 200);
    const fitted = lift();
    expect(fitted).toBe(200);
    fireEvent.pointerEnter(row());
    const seen: (string | null)[] = [];
    for (let i = 0; i < 3; i += 1) {
      fireEvent.click(zoomOut());
      seen.push(percent());
      expect(lift()).toBe(fitted);
      expect(row().style.transform).toBe(`translateY(-${fitted}px)`);
    }
    expect(seen).toEqual(["80%", "64%", "51%"]);
    fireEvent.pointerLeave(row());
    expect(lift()).toBeGreaterThan(fitted);
  });

  it("放大到超出舞台时同样停住，离开后退回底部", () => {
    render(<MediaViewer />);
    act(() => state().show([A], 0, "thread-1"));
    loadImage(200, 8000);
    const fitted = lift();
    fireEvent.pointerEnter(row());
    fireEvent.click(zoomIn());
    expect(lift()).toBe(fitted);
    fireEvent.pointerLeave(row());
    expect(lift()).toBe(0);
  });

  it("缩到下限后缩小按钮置灰、放大照常可点", () => {
    render(<MediaViewer />);
    act(() => state().show([A], 0, "thread-1"));
    loadImage(400, 200);
    const steps = Math.ceil(Math.log(1 / MIN_ZOOM) / Math.log(ZOOM_BUTTON_FACTOR));
    for (let i = 0; i < steps; i += 1) fireEvent.click(zoomOut());
    expect(percent()).toBe(`${MIN_ZOOM * 100}%`);
    expect(zoomOut()).toBeDisabled();
    fireEvent.click(zoomIn());
    expect(zoomOut()).not.toBeDisabled();
    expect(percent()).not.toBe(`${MIN_ZOOM * 100}%`);
  });

  it("已是 100% 时点「适应窗口」也会把画布滚回居中", () => {
    render(<MediaViewer />);
    act(() => state().show([A], 0, "thread-1"));
    loadImage(400, 200);
    const viewport = screen.getByTestId("media-viewer-image");
    Object.defineProperty(viewport, "scrollTop", { value: 50, writable: true });
    fireEvent.click(screen.getByRole("button", { name: "mediaViewer.fit" }));
    expect(viewport.scrollTop).toBe(0);
  });
});
