/**
 * 根因 B8：截图期间只拿掉会进画面的元素，覆盖层留着拦指针并显示「截图中」；
 * 截图成功 / 失败 / 卸载都恢复，评论框不卸载、文字保留、焦点还给输入框。
 */
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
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

import { useHtmlAnnotationStore } from "./htmlAnnotationStore";
import { LAYER_THREAD, enterMode, mountLayer, type LayerSetup } from "./layerTestHarness";

const OVERLAY_SIZE = { clientWidth: 800, clientHeight: 600 };

/** 截图挂起，直到测试调用返回的 settle。 */
function pendingCapture() {
  const control: { settle: (result: string | null | Error) => void } = { settle: () => undefined };
  captureMock.mockReset().mockImplementation(
    () =>
      new Promise<string | null>((resolve, reject) => {
        control.settle = (result) => (result instanceof Error ? reject(result) : resolve(result));
      }),
  );
  return control;
}

/** 点选、写评论、点保存，停在截图中。 */
async function startSaving(comment: string) {
  const overlay = enterMode();
  for (const [key, value] of Object.entries(OVERLAY_SIZE)) {
    Object.defineProperty(overlay, key, { configurable: true, value });
  }
  fireEvent.click(overlay, { clientX: 1, clientY: 1 });
  fireEvent.change(screen.getByRole("textbox"), { target: { value: comment } });
  fireEvent.click(screen.getByTestId("html-annotation-save"));
  await waitFor(() => expect(captureMock).toHaveBeenCalled());
  return overlay;
}

describe("HtmlAnnotationLayer · 截图中状态（B8）", () => {
  let layer: LayerSetup | null = null;

  beforeEach(() => {
    insertMock.mockReset().mockReturnValue(false);
    targetsMock
      .mockReset()
      .mockReturnValue([{ threadId: LAYER_THREAD, title: "a", pane: 1, focused: true }]);
    useHtmlAnnotationStore.setState({ pins: {}, nextId: {} });
  });
  afterEach(() => {
    layer?.unmount();
    layer = null;
  });

  it("截图中：覆盖层可见并拦指针，标记与评论框隐藏但不卸载，显示「截图中」", async () => {
    const capture = pendingCapture();
    layer = mountLayer();
    const overlay = await startSaving("改成蓝色");
    expect(overlay).not.toHaveClass("invisible");
    expect(overlay).toHaveClass("cursor-wait");
    expect(screen.getByTestId("html-annotation-marks")).toHaveClass("invisible");
    expect(screen.getByTestId("html-annotation-comment")).toHaveClass("invisible");
    expect(screen.getByTestId("html-annotation-capturing")).toHaveTextContent(
      "htmlAnnotate.capturing",
    );
    // 截图期间连续点击不换元素、不关评论框。
    fireEvent.click(overlay, { clientX: 1, clientY: 1 });
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("改成蓝色");
    await act(async () => capture.settle(null));
    await waitFor(() => screen.getByRole("status"));
    expect(screen.queryByTestId("html-annotation-capturing")).toBeNull();
  });

  it("截图失败（抛错）：恢复显示，评论框文字保留，焦点回到输入框", async () => {
    const capture = pendingCapture();
    layer = mountLayer();
    const overlay = await startSaving("改成蓝色");
    await act(async () => capture.settle(new Error("boom")));
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent("htmlAnnotate.failed"),
    );
    expect(overlay).toHaveClass("cursor-crosshair");
    expect(screen.getByTestId("html-annotation-marks")).not.toHaveClass("invisible");
    const box = screen.getByRole("textbox") as HTMLTextAreaElement;
    expect(screen.getByTestId("html-annotation-comment")).not.toHaveClass("invisible");
    expect(box.value).toBe("改成蓝色");
    expect(document.activeElement).toBe(box);
    expect(screen.queryByTestId("html-annotation-capturing")).toBeNull();
  });

  it("截图中卸载：不报错，之后截图结束也不抛", async () => {
    const capture = pendingCapture();
    layer = mountLayer();
    await startSaving("x");
    layer.unmount();
    layer = null;
    await act(async () => capture.settle(null));
    expect(screen.queryByTestId("html-annotation-overlay")).toBeNull();
  });
});
