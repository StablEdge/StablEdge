/**
 * 根因 B1：条数 / 截图上限按目标对话输入框里实际存在的注释 chip 计数，不按预览上的圆点。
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

import {
  HTML_ANNOTATION_MAX_PER_MESSAGE,
  HTML_ANNOTATION_SHOT_MAX_BYTES,
  HTML_ANNOTATION_SHOT_TOTAL_MAX_BYTES,
} from "../../../generated/htmlAnnotationProtocol";
import { HTML_ANNOTATION_REF_ATTR } from "./constants";
import { forgetShotBytes, rememberShotBytes } from "./shotBudget";
import { useHtmlAnnotationStore } from "./htmlAnnotationStore";
import {
  LAYER_FILE,
  LAYER_THREAD,
  annotate,
  enterMode,
  fakeComposer,
  mountLayer,
  type FakeComposer,
} from "./layerTestHarness";

const full = () => Array.from({ length: HTML_ANNOTATION_MAX_PER_MESSAGE }, () => ({}));

describe("HtmlAnnotationLayer · 上限按输入框 chip 计数（B1）", () => {
  let composer: FakeComposer | null = null;

  beforeEach(() => {
    captureMock.mockReset().mockResolvedValue("t1/in/shot.jpg");
    insertMock.mockReset().mockReturnValue(true);
    targetsMock
      .mockReset()
      .mockReturnValue([{ threadId: LAYER_THREAD, title: "a", pane: 1, focused: true }]);
    useHtmlAnnotationStore.setState({ pins: {}, nextId: {} });
    forgetShotBytes();
  });
  afterEach(() => {
    composer?.dispose();
    composer = null;
  });

  it("输入框已满时提示已满，不截图、不写入（即使预览上没有圆点）", async () => {
    composer = fakeComposer(LAYER_THREAD, full());
    mountLayer();
    expect(await annotate(enterMode())).toHaveTextContent("htmlAnnotate.limitReached");
    expect(captureMock).not.toHaveBeenCalled();
    expect(insertMock).not.toHaveBeenCalled();
  });

  it("删掉一个 chip 后可以再加", async () => {
    composer = fakeComposer(LAYER_THREAD, full());
    composer.root.querySelector(`[${HTML_ANNOTATION_REF_ATTR}]`)?.remove();
    mountLayer();
    expect(await annotate(enterMode())).toHaveTextContent("htmlAnnotate.added");
    expect(insertMock).toHaveBeenCalledTimes(1);
  });

  it("发送后输入框清空：圆点仍有 10 个也不误报已满", async () => {
    composer = fakeComposer(LAYER_THREAD);
    const pins = full().map((_, index) => ({
      id: index + 1,
      // 写进的是另一个（未挂载的）对话：圆点保留，但不该算进这条消息。
      threadId: "t-other",
      selector: "#title",
      comment: "c",
      hasShot: true,
    }));
    useHtmlAnnotationStore.setState({ pins: { [LAYER_FILE]: pins }, nextId: {} });
    mountLayer();
    expect(await annotate(enterMode())).toHaveTextContent("htmlAnnotate.added");
    expect(captureMock).toHaveBeenCalledWith(LAYER_THREAD, expect.anything(), 0);
  });

  it("截图字节已到上限：注释照加，明确提示未附截图", async () => {
    // 按单张上限预置字节，刚好占满整条消息的额度。
    const count = HTML_ANNOTATION_SHOT_TOTAL_MAX_BYTES / HTML_ANNOTATION_SHOT_MAX_BYTES;
    const shots = Array.from({ length: count }, (_, index) => {
      rememberShotBytes(`t1/in/${index}.jpg`, HTML_ANNOTATION_SHOT_MAX_BYTES);
      return { screenshot: `t1/in/${index}.jpg` };
    });
    composer = fakeComposer(LAYER_THREAD, shots);
    mountLayer();
    expect(await annotate(enterMode())).toHaveTextContent("htmlAnnotate.shotBudgetReached");
    expect(captureMock).not.toHaveBeenCalled();
    expect(insertMock.mock.calls[0][1][0].ref.screenshot).toBeNull();
  });
});
