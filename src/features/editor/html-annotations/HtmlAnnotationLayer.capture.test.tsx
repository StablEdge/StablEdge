/**
 * 根因 B5：截图区域外扩后不出 iframe；截图期间注释按钮与提示条也从画面上拿掉。
 */
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const captureMock = vi.hoisted(() => vi.fn());
const insertMock = vi.hoisted(() => vi.fn());
const targetsMock = vi.hoisted(() => vi.fn());

vi.mock("./captureShot", () => ({ captureAnnotationShot: captureMock }));
vi.mock("../../chat/composerInsert", () => ({ insertIntoComposer: insertMock }));
vi.mock("../../chat/composerTargets", () => ({ useComposerTargets: targetsMock }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

import { clampShotAxis, viewportRegion } from "./buildAnnotation";
import { HOST_CROP_PADDING_CSS_PX as PAD, MIN_SHOT_EDGE_CSS_PX } from "./constants";
import { useHtmlAnnotationStore } from "./htmlAnnotationStore";
import { LAYER_THREAD, enterMode, mountLayer, rect, type LayerSetup } from "./layerTestHarness";

/** 宿主裁切：四周外扩 PAD。 */
function hostCrop(region: { x: number; y: number; width: number; height: number }) {
  return {
    left: region.x - PAD,
    top: region.y - PAD,
    right: region.x + region.width + PAD,
    bottom: region.y + region.height + PAD,
  };
}

describe("截图区域夹在 iframe 内（B5）", () => {
  const FRAME = { left: 100, top: 50, width: 400, height: 300 };

  function regionFor(left: number, top: number, width: number, height: number) {
    const iframe = document.createElement("iframe");
    document.body.appendChild(iframe);
    iframe.getBoundingClientRect = () => rect(FRAME.left, FRAME.top, FRAME.width, FRAME.height);
    const el = iframe.contentDocument!.createElement("div");
    el.getBoundingClientRect = () => rect(left, top, width, height);
    const region = viewportRegion(el, iframe);
    iframe.remove();
    return region;
  }

  it("元素在 iframe 中间：区域不变，外扩后仍在 iframe 内", () => {
    const region = regionFor(50, 50, 100, 40);
    expect(region).toEqual({ x: 150, y: 100, width: 100, height: 40 });
  });

  it("元素贴着 / 超出 iframe 边：外扩后不越出 iframe", () => {
    const region = regionFor(-20, -10, 450, 400);
    const crop = hostCrop(region);
    expect(crop.left).toBeGreaterThanOrEqual(FRAME.left);
    expect(crop.top).toBeGreaterThanOrEqual(FRAME.top);
    expect(crop.right).toBeLessThanOrEqual(FRAME.left + FRAME.width);
    expect(crop.bottom).toBeLessThanOrEqual(FRAME.top + FRAME.height);
    expect(region.width).toBeGreaterThan(0);
  });

  it("元素完全滚出 iframe：区域为空，不截图", () => {
    const region = regionFor(0, 400, 100, 40);
    expect(region.width * region.height).toBe(0);
  });

  it("元素细到贴边被收没：保留最小边长并留在内侧", () => {
    const [start, length] = clampShotAxis(0, 2, 0, 100);
    expect(length).toBe(MIN_SHOT_EDGE_CSS_PX);
    expect(start).toBeGreaterThanOrEqual(PAD);
    expect(start + length + PAD).toBeLessThanOrEqual(100);
  });
});

describe("截图时隐藏注释按钮与提示（B5）", () => {
  let layer: LayerSetup | null = null;

  beforeEach(() => {
    insertMock.mockReset().mockReturnValue(true);
    targetsMock
      .mockReset()
      .mockReturnValue([{ threadId: LAYER_THREAD, title: "a", pane: 1, focused: true }]);
    useHtmlAnnotationStore.setState({ pins: {}, nextId: {} });
  });
  afterEach(() => {
    layer?.unmount();
    layer = null;
  });

  it("截图进行中按钮不可见，结束后恢复", async () => {
    let finish: (value: string | null) => void = () => undefined;
    captureMock.mockReset().mockImplementation(
      () =>
        new Promise<string | null>((resolve) => {
          finish = resolve;
        }),
    );
    layer = mountLayer();
    fireEvent.click(enterMode(), { clientX: 1, clientY: 1 });
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "x" } });
    fireEvent.click(screen.getByTestId("html-annotation-save"));
    await waitFor(() => expect(captureMock).toHaveBeenCalled());
    expect(screen.getByTestId("html-annotation-toggle")).toHaveClass("invisible");
    finish(null);
    await waitFor(() => screen.getByRole("status"));
    expect(screen.getByTestId("html-annotation-toggle")).not.toHaveClass("invisible");
  });
});
