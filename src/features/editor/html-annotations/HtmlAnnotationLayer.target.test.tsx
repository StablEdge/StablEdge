/**
 * B6（已拍板）：仍直接写进聚焦的对话分屏，保存后提示写明加到了哪个对话；拿不到标题时用通用说法。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const captureMock = vi.hoisted(() => vi.fn());
const insertMock = vi.hoisted(() => vi.fn());
const targetsMock = vi.hoisted(() => vi.fn());

vi.mock("./captureShot", () => ({ captureAnnotationShot: captureMock }));
vi.mock("../../chat/composerInsert", () => ({ insertIntoComposer: insertMock }));
vi.mock("../../chat/composerTargets", () => ({ useComposerTargets: targetsMock }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { title?: string }) =>
      options?.title ? `${key}|${options.title}` : key,
  }),
}));

import { useHtmlAnnotationStore } from "./htmlAnnotationStore";
import { annotate, enterMode, mountLayer, type LayerSetup } from "./layerTestHarness";

describe("HtmlAnnotationLayer · 写入目标提示（B6）", () => {
  let layer: LayerSetup | null = null;

  beforeEach(() => {
    captureMock.mockReset().mockResolvedValue("t2/in/shot.jpg");
    insertMock.mockReset().mockReturnValue(true);
    useHtmlAnnotationStore.setState({ pins: {}, nextId: {} });
  });
  afterEach(() => {
    layer?.unmount();
    layer = null;
  });

  it("多个分屏：写进聚焦的那个，提示带它的标题", async () => {
    targetsMock.mockReset().mockReturnValue([
      { threadId: "t1", title: "左边", pane: 1, focused: false },
      { threadId: "t2", title: "排查登录", pane: 2, focused: true },
    ]);
    layer = mountLayer();
    const status = await annotate(enterMode());
    expect(insertMock.mock.calls[0][0]).toBe("t2");
    expect(status).toHaveTextContent("htmlAnnotate.addedTo|排查登录");
  });

  it("目标对话没有标题：退回通用提示", async () => {
    targetsMock
      .mockReset()
      .mockReturnValue([{ threadId: "t1", title: "  ", pane: 1, focused: true }]);
    layer = mountLayer();
    const status = await annotate(enterMode());
    expect(status.textContent).toBe("htmlAnnotate.added");
  });

  it("截图失败时也写明目标对话", async () => {
    captureMock.mockResolvedValue(null);
    targetsMock
      .mockReset()
      .mockReturnValue([{ threadId: "t1", title: "a", pane: 1, focused: true }]);
    layer = mountLayer();
    expect((await annotate(enterMode())).textContent).toBe("htmlAnnotate.shotSkippedTo|a");
  });
});
