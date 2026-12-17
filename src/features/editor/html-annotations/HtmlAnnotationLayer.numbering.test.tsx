/**
 * 根因 B3：编号接在输入框已有 chip 之后（重启后草稿还原的 chip 不撞号）；
 * chip 从输入框删掉后，预览上同号的圆点跟着消失。
 */
import { act, screen, waitFor } from "@testing-library/react";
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

import { HTML_ANNOTATION_REF_ATTR } from "./constants";
import { nextAnnotationId } from "./composerAnnotations";
import type { HtmlAnnotation } from "./htmlAnnotationReference";
import { useHtmlAnnotationStore } from "./htmlAnnotationStore";
import { sampleAnnotation } from "./htmlAnnotationTestFixtures";
import {
  LAYER_FILE,
  LAYER_THREAD,
  annotate,
  enterMode,
  fakeComposer,
  mountLayer,
  type FakeComposer,
} from "./layerTestHarness";

describe("nextAnnotationId", () => {
  it("取同文件 chip 最大号 + 1 与会话编号中的较大者，别的文件不算", () => {
    const chips = [
      sampleAnnotation({ id: 2, file: "a.html" }),
      sampleAnnotation({ id: 9, file: "b.html" }),
    ];
    expect(nextAnnotationId(chips, "a.html", 1)).toBe(3);
    expect(nextAnnotationId(chips, "a.html", 5)).toBe(5);
    expect(nextAnnotationId([], "a.html", 1)).toBe(1);
  });
});

describe("HtmlAnnotationLayer · 编号与 chip 同步（B3）", () => {
  let composer: FakeComposer | null = null;

  beforeEach(() => {
    captureMock.mockReset().mockResolvedValue(null);
    targetsMock
      .mockReset()
      .mockReturnValue([{ threadId: LAYER_THREAD, title: "a", pane: 1, focused: true }]);
    useHtmlAnnotationStore.setState({ pins: {}, nextId: {} });
    // 模拟真实写入：chip 落进登记的输入框。
    insertMock
      .mockReset()
      .mockImplementation((_thread: string, parts: { ref: HtmlAnnotation }[]) => {
        composer?.add(parts[0].ref);
        return true;
      });
  });
  afterEach(() => {
    composer?.dispose();
    composer = null;
  });

  it("草稿里已有 #1 #2（内存编号已归零）：新注释从 #3 开始", async () => {
    composer = fakeComposer(LAYER_THREAD, [{}, {}]);
    mountLayer();
    await annotate(enterMode());
    expect(insertMock.mock.calls[0][1][0].ref.id).toBe(3);
    expect(screen.getByTestId("html-annotation-pin")).toHaveTextContent("3");
  });

  it("删掉 chip 后预览上对应的圆点消失", async () => {
    composer = fakeComposer(LAYER_THREAD);
    mountLayer();
    await annotate(enterMode());
    expect(screen.getByTestId("html-annotation-pin")).toHaveTextContent("1");
    act(() => {
      composer?.root.querySelector(`[${HTML_ANNOTATION_REF_ATTR}]`)?.remove();
    });
    await waitFor(() => expect(screen.queryByTestId("html-annotation-pin")).toBeNull());
    expect(useHtmlAnnotationStore.getState().pins[LAYER_FILE]).toEqual([]);
  });

  it("删掉 chip 后再加，编号仍然递增，不复用已删的号", async () => {
    composer = fakeComposer(LAYER_THREAD);
    mountLayer();
    const overlay = enterMode();
    await annotate(overlay);
    act(() => {
      composer?.root.querySelector(`[${HTML_ANNOTATION_REF_ATTR}]`)?.remove();
    });
    await waitFor(() => expect(screen.queryByTestId("html-annotation-pin")).toBeNull());
    void annotate(overlay);
    await waitFor(() => expect(insertMock).toHaveBeenCalledTimes(2));
    expect(insertMock.mock.calls[1][1][0].ref.id).toBe(2);
  });
});
