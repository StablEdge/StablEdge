/**
 * 按住 Space 临时放行：覆盖层不拦指针（可滚动、点击页面），松开恢复；
 * 焦点在输入框 / 评论框里不触发；窗口失焦时恢复。
 */
import { act, fireEvent, screen, within } from "@testing-library/react";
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

import { IME_PROCESS_KEY_CODE, SPACE_KEY } from "./constants";
import { useHtmlAnnotationStore } from "./htmlAnnotationStore";
import { LAYER_THREAD, enterMode, mountLayer, type LayerSetup } from "./layerTestHarness";

const PASS_CLASS = "pointer-events-none";
const overlay = () => screen.getByTestId("html-annotation-overlay");

describe("HtmlAnnotationLayer · Space 临时放行", () => {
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
    document.body.appendChild(outside);
  });
  afterEach(() => {
    layer?.unmount();
    layer = null;
    outside?.remove();
  });

  it("按住 Space 放行指针，松开恢复", () => {
    layer = mountLayer();
    enterMode();
    expect(document.activeElement).toBe(overlay());
    const down = new KeyboardEvent("keydown", { key: SPACE_KEY, bubbles: true, cancelable: true });
    act(() => {
      overlay().dispatchEvent(down);
    });
    expect(down.defaultPrevented).toBe(true);
    expect(overlay()).toHaveClass(PASS_CLASS);
    fireEvent.keyUp(overlay(), { key: SPACE_KEY });
    expect(overlay()).not.toHaveClass(PASS_CLASS);
  });

  it("放行期间悬停不画高亮", () => {
    layer = mountLayer();
    enterMode();
    fireEvent.keyDown(overlay(), { key: SPACE_KEY });
    fireEvent.pointerMove(overlay(), { clientX: 50, clientY: 30 });
    expect(screen.queryByTestId("html-annotation-highlight")).toBeNull();
  });

  it("焦点在评论框里：Space 是打字，不放行", () => {
    layer = mountLayer();
    fireEvent.click(enterMode(), { clientX: 1, clientY: 1 });
    const box = within(screen.getByTestId("html-annotation-comment")).getByRole("textbox");
    expect(document.activeElement).toBe(box);
    const down = new KeyboardEvent("keydown", { key: SPACE_KEY, bubbles: true, cancelable: true });
    act(() => {
      box.dispatchEvent(down);
    });
    expect(down.defaultPrevented).toBe(false);
    expect(overlay()).not.toHaveClass(PASS_CLASS);
  });

  it("焦点在对话输入框里：不放行", () => {
    layer = mountLayer();
    enterMode();
    outside!.focus();
    fireEvent.keyDown(outside!, { key: SPACE_KEY });
    expect(overlay()).not.toHaveClass(PASS_CLASS);
  });

  it("焦点在注释开关按钮上：Space 照常点按钮，不放行", () => {
    layer = mountLayer();
    enterMode();
    const toggle = screen.getByTestId("html-annotation-toggle");
    toggle.focus();
    const down = new KeyboardEvent("keydown", { key: SPACE_KEY, bubbles: true, cancelable: true });
    act(() => {
      toggle.dispatchEvent(down);
    });
    expect(down.defaultPrevented).toBe(false);
    expect(overlay()).not.toHaveClass(PASS_CLASS);
  });

  it("输入法组字中：不放行", () => {
    layer = mountLayer();
    enterMode();
    fireEvent.keyDown(overlay(), { key: SPACE_KEY, keyCode: IME_PROCESS_KEY_CODE });
    expect(overlay()).not.toHaveClass(PASS_CLASS);
  });

  it("窗口失焦时恢复", () => {
    layer = mountLayer();
    enterMode();
    fireEvent.keyDown(overlay(), { key: SPACE_KEY });
    expect(overlay()).toHaveClass(PASS_CLASS);
    fireEvent.blur(window);
    expect(overlay()).not.toHaveClass(PASS_CLASS);
  });

  it("放行期间点进页面后，在页面里松开 Space 也恢复", () => {
    layer = mountLayer();
    enterMode();
    fireEvent.keyDown(overlay(), { key: SPACE_KEY });
    fireEvent.keyUp(layer.iframe.contentWindow!, { key: SPACE_KEY });
    expect(overlay()).not.toHaveClass(PASS_CLASS);
  });
});
