/**
 * ↑ / ↓ 切父 / 子元素：评论为空（trim 后）时响应，有文字时不切；组字、带修饰键不响应；
 * 切换后评论框锚点跟着新元素，焦点留在评论框。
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

import { ARROW_DOWN_KEY, ARROW_UP_KEY, IME_PROCESS_KEY_CODE } from "./constants";
import { useHtmlAnnotationStore } from "./htmlAnnotationStore";
import { LAYER_THREAD, enterMode, mountLayer, rect, type LayerSetup } from "./layerTestHarness";

const dialog = () => screen.getByTestId("html-annotation-comment");
const commentInput = () => within(dialog()).getByRole("textbox") as HTMLTextAreaElement;

/** 在当前焦点上按一个键，返回事件（看是否被 preventDefault）。 */
function press(key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  act(() => {
    (document.activeElement ?? document.body).dispatchEvent(event);
  });
  return event;
}

describe("HtmlAnnotationLayer · 方向键切父 / 子元素", () => {
  let layer: LayerSetup | null = null;

  beforeEach(() => {
    captureMock.mockReset().mockResolvedValue(null);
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

  /** `section#wrap > h1#title`，点选 h1 打开评论框。 */
  function openOnTitle() {
    layer = mountLayer();
    const { doc } = layer;
    doc.body.innerHTML = '<section id="wrap"><h1 id="title">Hello</h1></section>';
    const wrap = doc.getElementById("wrap")!;
    const title = doc.getElementById("title")!;
    wrap.getBoundingClientRect = () => rect(0, 300, 400, 200);
    title.getBoundingClientRect = () => rect(10, 320, 200, 40);
    doc.elementFromPoint = () => title;
    fireEvent.click(enterMode(), { clientX: 1, clientY: 1 });
    expect(document.activeElement).toBe(commentInput());
  }

  it("空评论时 ↑ 切到父元素：锚点跟随、焦点留在评论框", () => {
    openOnTitle();
    const box = () => screen.getByTestId("html-annotation-highlight");
    expect(box().style.top).toBe("320px");
    const event = press(ARROW_UP_KEY);
    expect(event.defaultPrevented).toBe(true);
    expect(dialog()).toHaveAttribute("aria-label", expect.stringContaining("section#wrap"));
    // 评论框的锚点（选中高亮框）换成父元素的盒子；jsdom 下覆盖层尺寸为 0，评论框位置被夹取，不看它。
    expect(box().style.top).toBe("300px");
    expect(box().style.width).toBe("400px");
    expect(document.activeElement).toBe(commentInput());
  });

  it("只有空白的评论按空处理：↑ 照样切换", () => {
    openOnTitle();
    fireEvent.change(commentInput(), { target: { value: "   " } });
    press(ARROW_UP_KEY);
    expect(dialog()).toHaveAttribute("aria-label", expect.stringContaining("section#wrap"));
  });

  it("↑ 后 ↓ 回到原来的子元素", () => {
    openOnTitle();
    press(ARROW_UP_KEY);
    press(ARROW_DOWN_KEY);
    expect(dialog()).toHaveAttribute("aria-label", expect.stringContaining("h1#title"));
  });

  it("评论有文字时 ↑ 不切换、不拦截（留给光标移动）", () => {
    openOnTitle();
    fireEvent.change(commentInput(), { target: { value: "改成蓝色" } });
    const event = press(ARROW_UP_KEY);
    expect(event.defaultPrevented).toBe(false);
    expect(dialog()).toHaveAttribute("aria-label", expect.stringContaining("h1#title"));
    expect(commentInput().value).toBe("改成蓝色");
  });

  it("输入法组字时不切换", () => {
    openOnTitle();
    expect(press(ARROW_UP_KEY, { isComposing: true }).defaultPrevented).toBe(false);
    expect(press(ARROW_UP_KEY, { keyCode: IME_PROCESS_KEY_CODE }).defaultPrevented).toBe(false);
    expect(dialog()).toHaveAttribute("aria-label", expect.stringContaining("h1#title"));
  });

  it.each(["shiftKey", "ctrlKey", "altKey", "metaKey"] as const)(
    "带修饰键 %s 时不切换",
    (modifier) => {
      openOnTitle();
      const event = press(ARROW_UP_KEY, { [modifier]: true });
      expect(event.defaultPrevented).toBe(false);
      expect(dialog()).toHaveAttribute("aria-label", expect.stringContaining("h1#title"));
    },
  );

  it("焦点不在评论框（评论框已关、元素仍选中）时也响应", () => {
    openOnTitle();
    fireEvent.change(commentInput(), { target: { value: "改成蓝色" } });
    press("Escape");
    expect(screen.queryByTestId("html-annotation-comment")).toBeNull();
    expect(press(ARROW_UP_KEY).defaultPrevented).toBe(true);
    expect(screen.getByTestId("html-annotation-highlight-label")).toHaveTextContent("section#wrap");
  });
});
