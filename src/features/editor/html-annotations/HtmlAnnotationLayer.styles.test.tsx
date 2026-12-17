/**
 * 保存注释时附带被注释元素的计算样式（协议可选字段 `styles`）。
 */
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
import { LAYER_THREAD, annotate, enterMode, mountLayer, type LayerSetup } from "./layerTestHarness";

describe("HtmlAnnotationLayer · 计算样式", () => {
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

  it("点选保存：注释带上元素的 color / font-size / display / position", async () => {
    layer = mountLayer();
    const title = layer.doc.getElementById("title")!;
    title.setAttribute("style", "color: red; font-size: 32px; display: block; position: sticky");
    await annotate(enterMode());
    expect(insertMock.mock.calls[0][1][0].ref.styles).toMatchObject({
      color: "rgb(255, 0, 0)",
      font_size: "32px",
      display: "block",
      position: "sticky",
    });
  });
});
