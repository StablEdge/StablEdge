/**
 * C5 + C6：拖拽框选注释。区域为主（rect = 用户画的框，页面坐标），截图按框截；
 * 区域里的元素提示只用来填 selector / tag / text / html。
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

import {
  AREA_DRAG_THRESHOLD_PX,
  AREA_MIN_SIZE_PX,
  HOST_CROP_PADDING_CSS_PX as PAD,
  PIN_SIZE_PX,
} from "./constants";
import { useHtmlAnnotationStore } from "./htmlAnnotationStore";
import {
  LAYER_FILE,
  LAYER_THREAD,
  enterMode,
  mountLayer,
  rect,
  type LayerSetup,
} from "./layerTestHarness";

const SHOT = "t1/in/html-annot-area.jpg";

function drag(overlay: HTMLElement, from: [number, number], to: [number, number]) {
  fireEvent.pointerDown(overlay, { button: 0, pointerId: 1, clientX: from[0], clientY: from[1] });
  fireEvent.pointerMove(overlay, { pointerId: 1, clientX: to[0], clientY: to[1] });
  fireEvent.pointerUp(overlay, { pointerId: 1, clientX: to[0], clientY: to[1] });
  // 浏览器在 pointerup 后紧跟一次 click。
  fireEvent.click(overlay, { clientX: to[0], clientY: to[1] });
}

function scrollFrame(layer: LayerSetup, x: number, y: number) {
  Object.defineProperty(layer.iframe.contentWindow!, "scrollX", { value: x, configurable: true });
  Object.defineProperty(layer.iframe.contentWindow!, "scrollY", { value: y, configurable: true });
}

async function saveComment(text = "这块重排") {
  fireEvent.change(screen.getByRole("textbox"), { target: { value: text } });
  fireEvent.click(screen.getByTestId("html-annotation-save"));
  await waitFor(() => screen.getByRole("status"));
  return insertMock.mock.calls[0][1][0].ref;
}

describe("HtmlAnnotationLayer · 拖拽框选（C5 / C6）", () => {
  let layer: LayerSetup | null = null;

  beforeEach(() => {
    captureMock.mockReset().mockResolvedValue(SHOT);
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

  it("移动不超过阈值：仍按点击处理，点选元素", () => {
    layer = mountLayer();
    const overlay = enterMode();
    const near = 1 + AREA_DRAG_THRESHOLD_PX / 2;
    drag(overlay, [1, 1], [near, 1]);
    expect(screen.queryByTestId("html-annotation-area")).toBeNull();
    expect(screen.getByTestId("html-annotation-comment")).toHaveAttribute(
      "aria-label",
      expect.stringContaining("h1#title"),
    );
  });

  it("拖出的框小于最小尺寸：当作点击", () => {
    layer = mountLayer();
    const overlay = enterMode();
    drag(overlay, [1, 1], [1 + AREA_MIN_SIZE_PX * 2, 1 + AREA_MIN_SIZE_PX / 2]);
    expect(screen.queryByTestId("html-annotation-area")).toBeNull();
    expect(screen.getByTestId("html-annotation-comment")).toHaveAttribute(
      "aria-label",
      expect.stringContaining("h1#title"),
    );
  });

  it("拖拽中显示虚线框；松手后吞掉紧随的 click，打开区域评论框", () => {
    layer = mountLayer();
    const overlay = enterMode();
    fireEvent.pointerDown(overlay, { button: 0, pointerId: 1, clientX: 300, clientY: 300 });
    fireEvent.pointerMove(overlay, { pointerId: 1, clientX: 400, clientY: 350 });
    const draft = screen.getByTestId("html-annotation-area");
    expect(draft.style.left).toBe("300px");
    expect(draft.style.width).toBe("100px");
    fireEvent.pointerUp(overlay, { pointerId: 1, clientX: 400, clientY: 350 });
    fireEvent.click(overlay, { clientX: 400, clientY: 350 });
    expect(screen.getByTestId("html-annotation-comment")).toHaveAttribute(
      "aria-label",
      "htmlAnnotate.areaLabel",
    );
    expect(screen.queryByTestId("html-annotation-highlight")).toBeNull();
  });

  it("Esc 先取消正在进行的拖拽，不退出注释模式，随后的 click 也不点选", () => {
    layer = mountLayer();
    const overlay = enterMode();
    fireEvent.pointerDown(overlay, { button: 0, pointerId: 1, clientX: 300, clientY: 300 });
    fireEvent.pointerMove(overlay, { pointerId: 1, clientX: 400, clientY: 350 });
    fireEvent.keyDown(overlay, { key: "Escape" });
    expect(screen.queryByTestId("html-annotation-area")).toBeNull();
    expect(screen.getByTestId("html-annotation-overlay")).toBeInTheDocument();
    fireEvent.pointerUp(overlay, { pointerId: 1, clientX: 400, clientY: 350 });
    fireEvent.click(overlay, { clientX: 400, clientY: 350 });
    expect(screen.queryByTestId("html-annotation-comment")).toBeNull();
  });

  it("区域注释：rect 是页面坐标（含滚动），截图按框截，提示元素填 selector 等字段", async () => {
    layer = mountLayer();
    scrollFrame(layer, 0, 100);
    const overlay = enterMode();
    // 框住 #title（视口 10,20 200×40）。
    drag(overlay, [5, 15], [215, 65]);
    const ref = await saveComment();
    expect(ref).toMatchObject({
      kind: "area",
      left: 5,
      top: 115,
      width: 210,
      height: 50,
      selector: "#title",
      tag: "h1",
      text: "Hello",
      screenshot: SHOT,
    });
    expect(ref.html).toContain("<h1");
    expect(ref.styles).not.toBeNull();
    expect(captureMock).toHaveBeenCalledWith(
      LAYER_THREAD,
      // 框左缘 5 落在宿主外扩带里，收进 PAD；视口坐标 = 页面坐标 − 滚动。
      { x: PAD, y: 15, width: 215 - PAD, height: 50 },
      0,
    );
  });

  it("框里没有合适的提示元素：selector / tag / text / html 为空，lines 与 styles 为 null", async () => {
    layer = mountLayer();
    layer.doc.elementFromPoint = () => null;
    const overlay = enterMode();
    drag(overlay, [300, 300], [400, 360]);
    const ref = await saveComment();
    expect(ref).toMatchObject({
      kind: "area",
      selector: "",
      tag: "",
      text: "",
      html: "",
      lines: null,
      approx: false,
      styles: null,
      left: 300,
      top: 300,
      width: 100,
      height: 60,
    });
  });

  it("区域注释的编号画在框的左上角，并随滚动移动", async () => {
    layer = mountLayer();
    layer.doc.elementFromPoint = () => null;
    const overlay = enterMode();
    drag(overlay, [300, 300], [400, 360]);
    await saveComment();
    const pin = screen.getByTestId("html-annotation-pin");
    expect(pin.style.left).toBe(`${300 - PIN_SIZE_PX / 2}px`);
    expect(pin.style.top).toBe(`${300 - PIN_SIZE_PX / 2}px`);
    expect(useHtmlAnnotationStore.getState().pins[LAYER_FILE][0].region).toEqual({
      left: 300,
      top: 300,
      width: 100,
      height: 60,
    });
    scrollFrame(layer, 0, 50);
    fireEvent.scroll(layer.iframe.contentWindow!);
    await waitFor(() =>
      expect(screen.getByTestId("html-annotation-pin").style.top).toBe(
        `${250 - PIN_SIZE_PX / 2}px`,
      ),
    );
  });

  it("滚出视口的区域：截图区域为空", async () => {
    layer = mountLayer();
    layer.doc.elementFromPoint = () => null;
    layer.iframe.getBoundingClientRect = () => rect(0, 0, 800, 600);
    const overlay = enterMode();
    drag(overlay, [300, 300], [400, 360]);
    scrollFrame(layer, 0, 1000);
    const ref = await saveComment();
    const region = captureMock.mock.calls[0][1];
    expect(region.width * region.height).toBe(0);
    expect(ref.top).toBe(300);
  });
});
