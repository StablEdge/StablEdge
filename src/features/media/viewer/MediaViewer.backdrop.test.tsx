import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MediaViewer } from "./MediaViewer";
import { srcItem } from "./mediaSource";
import { useMediaViewerStore } from "./mediaViewerStore";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh-CN" } }),
}));
vi.mock("../../../i18n", () => ({ i18n: { t: (key: string) => key } }));
vi.mock("../../../platform/log", () => ({ logger: { warn: vi.fn(), info: vi.fn() } }));
vi.mock("./mediaActions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./mediaActions")>()),
  saveMediaAs: vi.fn(() => Promise.resolve()),
}));
vi.mock("./useVideoBlobUrl", () => ({
  useVideoBlobUrl: () => ({ status: "loading", size: null }),
}));

const A = srcItem("data:image/png;base64,AAAA", "a.png");
const B = srcItem("data:image/png;base64,BBBB", "b.png");
const C = srcItem("data:image/png;base64,CCCC", "c.png");

function state() {
  return useMediaViewerStore.getState();
}

function openViewer() {
  render(<MediaViewer />);
  act(() => state().show([A, B, C], 1, "thread-1"));
}

/** 在同一元素上的一次完整点击：按下、松开、click。 */
function press(target: Element) {
  fireEvent.pointerDown(target);
  fireEvent.pointerUp(target);
  fireEvent.click(target);
}

function isOpen() {
  return state().items.length > 0;
}

/** 画布里图片四周的留白层（viewport 的内容层）。 */
function canvasPadding() {
  const padding = screen.getByTestId("media-viewer-image").firstElementChild;
  if (!padding) throw new Error("canvas padding layer missing");
  return padding;
}

/** 图片所在的居中舞台层（文件名行与工具栏行之间）。 */
function stage() {
  return screen.getByTestId("media-viewer-stage");
}

beforeEach(() => {
  act(() => state().close());
});

describe("MediaViewer 点击遮罩关闭", () => {
  it.each([
    ["查看器根遮罩", () => screen.getByTestId("media-viewer")],
    ["舞台空白", stage],
    ["图片四周留白", canvasPadding],
    ["工具栏行留白", () => screen.getByTestId("media-toolbar-row")],
    ["文件名行留白", () => screen.getByTestId("media-viewer-title")],
  ])("在%s上按下并松开 → 关闭", (_label, target) => {
    openViewer();
    press(target());
    expect(isOpen()).toBe(false);
  });

  it("点击图片本身 → 不关闭", () => {
    openViewer();
    press(screen.getByRole("img", { name: "b.png" }));
    expect(isOpen()).toBe(true);
  });

  it.each([
    ["上一张箭头", "mediaViewer.prev"],
    ["下一张箭头", "mediaViewer.next"],
    ["工具条放大", "preview.zoomIn"],
    ["工具条旋转", "preview.rotateLeft"],
    ["工具栏另存为", "artifacts:action.saveAs"],
  ])("点击%s → 不关闭", (_label, name) => {
    openViewer();
    press(screen.getByRole("button", { name }));
    expect(isOpen()).toBe(true);
  });

  it("点击工具栏本身（按钮之间的缝）→ 不关闭", () => {
    openViewer();
    press(screen.getByTestId("media-viewer-toolbar"));
    expect(isOpen()).toBe(true);
  });

  it("点击文件名文字 → 不关闭", () => {
    openViewer();
    press(screen.getByText("b.png"));
    expect(isOpen()).toBe(true);
  });

  it("在图片上按下、在遮罩上松开（拖拽）→ 不关闭", () => {
    openViewer();
    const image = screen.getByRole("img", { name: "b.png" });
    fireEvent.pointerDown(image);
    fireEvent.pointerUp(canvasPadding());
    fireEvent.click(canvasPadding());
    expect(isOpen()).toBe(true);
  });

  it("在遮罩上按下、在遮罩上松开 → 关闭", () => {
    openViewer();
    const backdrop = canvasPadding();
    fireEvent.pointerDown(backdrop);
    fireEvent.pointerUp(backdrop);
    fireEvent.click(backdrop);
    expect(isOpen()).toBe(false);
  });

  it("按 Esc → 关闭", () => {
    openViewer();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(isOpen()).toBe(false);
  });
});
