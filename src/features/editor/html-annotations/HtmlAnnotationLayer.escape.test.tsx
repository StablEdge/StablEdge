/**
 * 根因 B4：Esc 只在焦点位于预览区域内时处理；输入法组字时的 Esc 不关评论框。
 */
import { fireEvent, screen, within } from "@testing-library/react";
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

import { IME_PROCESS_KEY_CODE } from "./constants";
import { useHtmlAnnotationStore } from "./htmlAnnotationStore";
import { LAYER_THREAD, enterMode, mountLayer, type LayerSetup } from "./layerTestHarness";

const commentInput = () =>
  within(screen.getByTestId("html-annotation-comment")).getByRole("textbox") as HTMLTextAreaElement;

describe("HtmlAnnotationLayer · Esc 作用范围（B4）", () => {
  let layer: LayerSetup | null = null;
  let outside: HTMLTextAreaElement | null = null;

  beforeEach(() => {
    captureMock.mockReset().mockResolvedValue(null);
    insertMock.mockReset().mockReturnValue(true);
    targetsMock
      .mockReset()
      .mockReturnValue([{ threadId: LAYER_THREAD, title: "a", pane: 1, focused: true }]);
    useHtmlAnnotationStore.setState({ pins: {}, nextId: {} });
    outside = document.createElement("textarea");
    outside.setAttribute("data-testid", "chat-input");
    document.body.appendChild(outside);
  });
  afterEach(() => {
    layer?.unmount();
    layer = null;
    outside?.remove();
  });

  it("焦点在对话输入框时 Esc 放行：不退出注释模式、不拦截事件", () => {
    layer = mountLayer();
    enterMode();
    outside!.focus();
    const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    const bubbled = vi.fn();
    outside!.addEventListener("keydown", bubbled);
    outside!.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(bubbled).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("html-annotation-overlay")).toBeInTheDocument();
  });

  it("焦点在预览内时 Esc 逐级退出", () => {
    layer = mountLayer();
    fireEvent.click(enterMode(), { clientX: 1, clientY: 1 });
    expect(document.activeElement).toBe(commentInput());
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByTestId("html-annotation-comment")).toBeNull();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByTestId("html-annotation-overlay")).toBeNull();
  });

  it("输入法组字时按 Esc 不关闭评论框，文字保留", () => {
    layer = mountLayer();
    fireEvent.click(enterMode(), { clientX: 1, clientY: 1 });
    const box = commentInput();
    fireEvent.change(box, { target: { value: "改成" } });
    fireEvent.keyDown(box, { key: "Escape", isComposing: true });
    fireEvent.keyDown(box, { key: "Escape", keyCode: IME_PROCESS_KEY_CODE });
    expect(screen.getByTestId("html-annotation-comment")).toBeInTheDocument();
    expect(commentInput().value).toBe("改成");
  });
});
