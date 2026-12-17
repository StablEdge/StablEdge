/**
 * Shift / Ctrl / ⌘ + 点击多选：一条评论一张 chip；第一个元素写顶层字段，其余写 targets
 * （各带行号与计算样式）；截图截外接框并集；超过上限给提示。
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

import { HTML_ANNOTATION_MAX_TARGETS } from "../../../generated/htmlAnnotationProtocol";
import { useHtmlAnnotationStore } from "./htmlAnnotationStore";
import {
  LAYER_THREAD,
  enterMode,
  hitElement,
  mountLayer,
  rect,
  type LayerSetup,
} from "./layerTestHarness";

const SOURCE = '<h1 id="title">Hello</h1>\n<p id="other">World</p>\n';

async function save(text = "统一间距") {
  fireEvent.change(screen.getByRole("textbox"), { target: { value: text } });
  fireEvent.click(screen.getByTestId("html-annotation-save"));
  await waitFor(() => screen.getByRole("status"));
  return insertMock.mock.calls[0][1][0].ref;
}

describe("HtmlAnnotationLayer · 多选", () => {
  let layer: LayerSetup | null = null;

  beforeEach(() => {
    captureMock.mockReset().mockResolvedValue("t1/in/multi.jpg");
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

  function pickBoth(modifier: "shiftKey" | "ctrlKey" | "metaKey") {
    layer = mountLayer({ getSource: () => SOURCE });
    const overlay = enterMode();
    fireEvent.click(overlay, { clientX: 1, clientY: 1 });
    hitElement(layer.doc, "other");
    fireEvent.click(overlay, { clientX: 1, clientY: 110, [modifier]: true });
    return overlay;
  }

  it.each(["shiftKey", "ctrlKey", "metaKey"] as const)("%s + 点击加入选择", (modifier) => {
    pickBoth(modifier);
    expect(screen.getAllByTestId("html-annotation-highlight")).toHaveLength(2);
    expect(screen.getByTestId("html-annotation-comment")).toHaveAttribute(
      "aria-label",
      "htmlAnnotate.multiLabel",
    );
  });

  it("保存为一条注释：第一个写顶层，其余写 targets（带行号与样式），截图截外接框并集", async () => {
    pickBoth("shiftKey");
    const ref = await save();
    expect(insertMock).toHaveBeenCalledTimes(1);
    expect(insertMock.mock.calls[0][1]).toHaveLength(1);
    expect(ref).toMatchObject({ kind: "element", selector: "#title", tag: "h1", lines: "1" });
    expect(ref.targets).toHaveLength(1);
    expect(ref.targets[0]).toMatchObject({
      selector: "#other",
      tag: "p",
      text: "World",
      lines: "2",
      approx: false,
      left: 10,
      top: 100,
      width: 200,
      height: 40,
    });
    expect(ref.targets[0].styles).not.toBeNull();
    // #title 10,20 200×40 与 #other 10,100 200×40 的并集。
    expect(captureMock).toHaveBeenCalledWith(
      LAYER_THREAD,
      { x: 10, y: 20, width: 200, height: 120 },
      0,
    );
    expect(screen.getAllByTestId("html-annotation-pin")).toHaveLength(1);
  });

  it("单选不带 targets 键", async () => {
    layer = mountLayer();
    fireEvent.click(enterMode(), { clientX: 1, clientY: 1 });
    const ref = await save();
    expect(ref).not.toHaveProperty("targets");
  });

  it("多选增删时评论保留；再次修饰键点已选元素会移出", () => {
    const overlay = pickBoth("shiftKey");
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "保留" } });
    fireEvent.click(overlay, { clientX: 1, clientY: 110, shiftKey: true });
    expect(screen.getAllByTestId("html-annotation-highlight")).toHaveLength(1);
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("保留");
  });

  it("超过上限：选中不变，提示 targetsLimit", () => {
    layer = mountLayer();
    const doc = layer.doc;
    const ids = Array.from({ length: HTML_ANNOTATION_MAX_TARGETS + 1 }, (_, i) => `n${i}`);
    doc.body.innerHTML = ids.map((id) => `<div id="${id}">${id}</div>`).join("");
    ids.forEach((id, i) => {
      doc.getElementById(id)!.getBoundingClientRect = () => rect(10, i * 30, 100, 20);
    });
    const overlay = enterMode();
    ids.forEach((id) => {
      hitElement(doc, id);
      fireEvent.click(overlay, { clientX: 1, clientY: 1, shiftKey: true });
    });
    expect(screen.getAllByTestId("html-annotation-highlight")).toHaveLength(
      HTML_ANNOTATION_MAX_TARGETS,
    );
    expect(screen.getByRole("status")).toHaveTextContent("htmlAnnotate.targetsLimit");
  });
});
