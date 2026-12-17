/**
 * C2：保存注释时按预览实际渲染的源文本反查行号；dirty 强制 approx；反查失败不阻塞保存，
 * selector 与文本片段照常发。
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

/** 与 mountLayer 里 iframe 的 body 结构同构：h1 在第 3 行，p 在第 4 行。 */
const SOURCE =
  '<html>\n<body>\n<h1 id="title">Hello</h1>\n<p id="other">World</p>\n</body>\n</html>';

const savedRef = () => insertMock.mock.calls[0][1][0].ref;

describe("HtmlAnnotationLayer · 源码行号（C2）", () => {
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

  it("有源文本：注释带行号，approx=false", async () => {
    layer = mountLayer({ getSource: () => SOURCE });
    await annotate(enterMode());
    expect(savedRef()).toMatchObject({ lines: "3", approx: false, selector: "#title" });
  });

  it("dirty：行号照算，approx 强制为 true", async () => {
    layer = mountLayer({ getSource: () => SOURCE, dirty: true });
    await annotate(enterMode());
    expect(savedRef()).toMatchObject({ lines: "3", approx: true });
  });

  it("拿不到源文本：lines 为空，selector / text 照常发，保存不受影响", async () => {
    layer = mountLayer({ getSource: () => null });
    expect(await annotate(enterMode())).toHaveTextContent("htmlAnnotate.shotSkipped");
    expect(savedRef()).toMatchObject({
      lines: null,
      approx: false,
      selector: "#title",
      text: "Hello",
    });
  });

  it("反查抛错：不阻塞保存", async () => {
    layer = mountLayer({
      getSource: () => {
        throw new Error("boom");
      },
    });
    expect(await annotate(enterMode())).toHaveTextContent("htmlAnnotate.shotSkipped");
    expect(savedRef()).toMatchObject({ lines: null, selector: "#title" });
  });
});
