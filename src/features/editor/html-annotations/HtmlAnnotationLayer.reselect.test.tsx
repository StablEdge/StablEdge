/**
 * B7（已拍板）：评论框开着时改点另一个元素，评论清空；预览刷新后按选择器重新绑定的
 * 还是同一个元素，不清空（不破坏 B2）。
 */
import { fireEvent, screen } from "@testing-library/react";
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
import {
  LAYER_THREAD,
  enterMode,
  hitElement,
  mountLayer,
  rect,
  type LayerSetup,
} from "./layerTestHarness";

const commentValue = () => (screen.getByRole("textbox") as HTMLTextAreaElement).value;

describe("HtmlAnnotationLayer · 换元素清空评论（B7）", () => {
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

  function openWithComment(text: string) {
    layer = mountLayer();
    const overlay = enterMode();
    fireEvent.click(overlay, { clientX: 1, clientY: 1 });
    fireEvent.change(screen.getByRole("textbox"), { target: { value: text } });
    return { overlay, setup: layer };
  }

  it("评论框开着时点另一个元素：输入框清空", () => {
    const { overlay, setup } = openWithComment("改成蓝色");
    hitElement(setup.doc, "other");
    fireEvent.click(overlay, { clientX: 1, clientY: 110 });
    expect(screen.getByTestId("html-annotation-comment")).toHaveAttribute(
      "aria-label",
      expect.stringContaining("p#other"),
    );
    expect(commentValue()).toBe("");
  });

  it("再点同一个元素：文字保留", () => {
    const { overlay } = openWithComment("改成蓝色");
    fireEvent.click(overlay, { clientX: 1, clientY: 1 });
    expect(commentValue()).toBe("改成蓝色");
  });

  it("预览刷新后按选择器重新绑定同一元素：不清空", () => {
    const { setup } = openWithComment("改成蓝色");
    setup.doc.body.innerHTML = '<h1 id="title">Hello v2</h1><p id="other">World</p>';
    setup.doc.getElementById("title")!.getBoundingClientRect = () => rect(10, 20, 200, 40);
    fireEvent.load(setup.iframe);
    expect(screen.getByTestId("html-annotation-comment")).toBeInTheDocument();
    expect(commentValue()).toBe("改成蓝色");
  });
});
