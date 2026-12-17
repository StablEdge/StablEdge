import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../platform/invoke", () => ({
  invokeCmd: vi.fn(async () => undefined),
  CommandError: { is: () => false },
}));

import { useEditorStore } from "../../../stores/editorStore";
import { newFileTab } from "../../../stores/editorTabs";
import { DIFF_BASE } from "./constants";
import { canShowFileDiff, diffPathKey, useDiffViewStore } from "./diffViewStore";

const PATH = "D:\\ws\\A.ts";

beforeEach(() => {
  useDiffViewStore.setState({ byPath: {} });
  useEditorStore.setState({ tabs: [{ ...newFileTab(PATH), loading: false }] });
});

describe("useDiffViewStore", () => {
  it("按路径记录对比态，不区分分隔符与大小写", () => {
    useDiffViewStore.getState().open(PATH, DIFF_BASE.HEAD);
    expect(useDiffViewStore.getState().byPath[diffPathKey("d:/ws/a.ts")]).toEqual({
      base: DIFF_BASE.HEAD,
    });
    useDiffViewStore.getState().close("d:/WS/a.ts");
    expect(useDiffViewStore.getState().byPath).toEqual({});
  });

  it("切换基准", () => {
    useDiffViewStore.getState().open(PATH);
    useDiffViewStore.getState().setBase(PATH, DIFF_BASE.THREAD);
    expect(useDiffViewStore.getState().byPath[diffPathKey(PATH)]?.base).toBe(DIFF_BASE.THREAD);
  });

  it("标签关掉后丢弃对比态", () => {
    useDiffViewStore.getState().open(PATH);
    useEditorStore.setState({ tabs: [] });
    expect(useDiffViewStore.getState().byPath).toEqual({});
  });
});

describe("canShowFileDiff", () => {
  const ready = { ...newFileTab(PATH), loading: false };

  it("已读入的文本文件可以对比", () => {
    expect(canShowFileDiff(ready)).toBe(true);
  });

  it("加载中、出错、过大或非文本都不进对比视图", () => {
    expect(canShowFileDiff({ ...ready, loading: true })).toBe(false);
    expect(canShowFileDiff({ ...ready, error: "x" })).toBe(false);
    expect(canShowFileDiff({ ...ready, oversized: true })).toBe(false);
    expect(canShowFileDiff({ ...ready, fileKind: "image" })).toBe(false);
  });
});
