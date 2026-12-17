/**
 * 截图额度按整条消息里截图的实际字节累加（不按张数、不分文件）：
 * 两个文件各 6 条、跨文件累计超额、单张截图过大三种情形。
 */
import { screen, waitFor } from "@testing-library/react";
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
  HTML_ANNOTATION_SHOT_TOTAL_MAX_BYTES,
} from "../../../generated/htmlAnnotationProtocol";
import type { HtmlAnnotation } from "./htmlAnnotationReference";
import { useHtmlAnnotationStore } from "./htmlAnnotationStore";
import {
  LAYER_FILE,
  LAYER_THREAD,
  annotate,
  enterMode,
  fakeComposer,
  mountLayer,
  type FakeComposer,
  type LayerSetup,
} from "./layerTestHarness";
import { ShotTooLargeError, forgetShotBytes, rememberShotBytes } from "./shotBudget";
import { sampleAnnotation } from "./htmlAnnotationTestFixtures";

const OTHER_FILE = "D:/proj/other.html";
const KIB = 1024;
const PER_FILE = 6;

let shotSeq = 0;
/** 截图 mock：每次返回新路径，并按 `bytes` 记下它的大小（相当于宿主落盘后 fs_stat 的结果）。 */
function shotsOf(bytes: number) {
  captureMock.mockImplementation(async () => {
    shotSeq += 1;
    const path = `t1/in/new-${shotSeq}.jpg`;
    rememberShotBytes(path, bytes);
    return path;
  });
}

/** 输入框里预置 `count` 条带截图的注释（来自 `file`），每张 `bytes` 字节。 */
function presetShots(composer: FakeComposer, file: string, count: number, bytes: number) {
  for (let i = 0; i < count; i += 1) {
    const path = `t1/in/${file.length}-${i}.jpg`;
    rememberShotBytes(path, bytes);
    composer.add(sampleAnnotation({ id: 100 + i, file, screenshot: path }));
  }
}

const lastRef = (): HtmlAnnotation => insertMock.mock.calls.at(-1)![1][0].ref;

describe("HtmlAnnotationLayer · 截图按实际字节累加", () => {
  let composer: FakeComposer | null = null;
  let layer: LayerSetup | null = null;

  beforeEach(() => {
    captureMock.mockReset();
    insertMock.mockReset().mockImplementation((_thread: string, content) => {
      composer?.add(content[0].ref);
      return true;
    });
    targetsMock
      .mockReset()
      .mockReturnValue([{ threadId: LAYER_THREAD, title: "", pane: 1, focused: true }]);
    useHtmlAnnotationStore.setState({ pins: {}, nextId: {} });
    forgetShotBytes();
    composer = fakeComposer(LAYER_THREAD);
  });
  afterEach(() => {
    layer?.unmount();
    layer = null;
    composer?.dispose();
    composer = null;
  });

  it("两个文件各 6 条小截图：都附截图，直到条数上限（不再按 6 张截断）", async () => {
    shotsOf(100 * KIB);
    presetShots(composer!, OTHER_FILE, PER_FILE, 100 * KIB);
    layer = mountLayer();
    const overlay = enterMode();
    const fits = HTML_ANNOTATION_MAX_PER_MESSAGE - PER_FILE;
    for (let i = 0; i < PER_FILE; i += 1) {
      // 上一次的提示还挂着：按写入次数 / 提示文字等这一次保存结束。
      await annotate(overlay, `c${i}`);
      if (i < fits) {
        await waitFor(() => expect(insertMock).toHaveBeenCalledTimes(i + 1));
        expect(screen.getByRole("status")).toHaveTextContent("htmlAnnotate.added");
        expect(lastRef().screenshot).not.toBeNull();
        expect(lastRef().file).toBe(LAYER_FILE);
      } else {
        await waitFor(() =>
          expect(screen.getByRole("status")).toHaveTextContent("htmlAnnotate.limitReached"),
        );
      }
    }
    expect(insertMock).toHaveBeenCalledTimes(fits);
    const shots = composer!.root.querySelectorAll("[data-html-annotation-ref]");
    expect(shots).toHaveLength(HTML_ANNOTATION_MAX_PER_MESSAGE);
  });

  it("跨文件累计：另一个文件的截图已占用大半，新截图加上就超额 → 不附截图并提示已达上限", async () => {
    const used = 500 * KIB;
    presetShots(composer!, OTHER_FILE, PER_FILE, used);
    const remaining = HTML_ANNOTATION_SHOT_TOTAL_MAX_BYTES - used * PER_FILE;
    shotsOf(remaining + 1);
    layer = mountLayer();
    expect(await annotate(enterMode())).toHaveTextContent("htmlAnnotate.shotBudgetReached");
    expect(captureMock).toHaveBeenCalledWith(LAYER_THREAD, expect.anything(), used * PER_FILE);
    expect(lastRef().screenshot).toBeNull();
  });

  it("跨文件累计：剩余额度装得下就照常附截图", async () => {
    const used = 500 * KIB;
    presetShots(composer!, OTHER_FILE, PER_FILE, used);
    shotsOf(HTML_ANNOTATION_SHOT_TOTAL_MAX_BYTES - used * PER_FILE);
    layer = mountLayer();
    expect(await annotate(enterMode())).toHaveTextContent("htmlAnnotate.added");
    expect(lastRef().screenshot).not.toBeNull();
  });

  it("已用满额度：不截图，直接提示已达上限", async () => {
    presetShots(composer!, OTHER_FILE, 1, HTML_ANNOTATION_SHOT_TOTAL_MAX_BYTES);
    layer = mountLayer();
    expect(await annotate(enterMode())).toHaveTextContent("htmlAnnotate.shotBudgetReached");
    expect(captureMock).not.toHaveBeenCalled();
  });

  it("单张截图降质量后仍过大：注释照加，提示截图过大（与已达上限分开）", async () => {
    captureMock.mockRejectedValue(new ShotTooLargeError());
    layer = mountLayer();
    expect(await annotate(enterMode())).toHaveTextContent("htmlAnnotate.shotTooLarge");
    expect(lastRef().screenshot).toBeNull();
  });
});
