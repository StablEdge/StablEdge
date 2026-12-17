import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EditChange } from "../../../generated/commands";

const mocks = vi.hoisted(() => ({
  confirmHunkEdit: vi.fn(),
  revertHunkEdit: vi.fn(),
}));
vi.mock("../../../components/editor/hunkActions", () => mocks);

import { computeHunks } from "../../../components/editor/gitHunks";
import { createDiffHunkHandlers, type DiffHunkContext } from "./diffHunkHandlers";

const PATH = "D:/ws/a.ts";
const BASELINE = "a\nb\nc\n";
const CURRENT = "a\nB\nc\n";
const CHANGE: EditChange = {
  path: PATH,
  kind: "modified",
  added: 1,
  removed: 1,
  churnAdded: 1,
  churnRemoved: 1,
  binary: false,
};
const [HUNK] = computeHunks(BASELINE, CURRENT);

function ctx(overrides: Partial<DiffHunkContext> = {}): DiffHunkContext {
  return {
    threadId: "t1",
    path: PATH,
    change: CHANGE,
    baseline: BASELINE,
    actionable: true,
    current: CURRENT,
    ...overrides,
  };
}

beforeEach(() => {
  mocks.confirmHunkEdit.mockReset();
  mocks.revertHunkEdit.mockReset();
});

describe("createDiffHunkHandlers", () => {
  it("保留走 confirmHunkEdit，新基线回传给视图", async () => {
    mocks.confirmHunkEdit.mockResolvedValue(CURRENT);
    const onBaseline = vi.fn();
    createDiffHunkHandlers(() => ctx(), onBaseline).onConfirmHunk(HUNK);
    expect(mocks.confirmHunkEdit).toHaveBeenCalledWith("t1", CHANGE, BASELINE, CURRENT, HUNK);
    await vi.waitFor(() => expect(onBaseline).toHaveBeenCalledWith(PATH, CURRENT));
  });

  it("保留失败（返回 null）不改左侧", async () => {
    mocks.confirmHunkEdit.mockResolvedValue(null);
    const onBaseline = vi.fn();
    createDiffHunkHandlers(() => ctx(), onBaseline).onConfirmHunk(HUNK);
    await Promise.resolve();
    await Promise.resolve();
    expect(onBaseline).not.toHaveBeenCalled();
  });

  it("撤销走 revertHunkEdit，按标签路径写回", () => {
    createDiffHunkHandlers(() => ctx(), vi.fn()).onRevertHunk(HUNK);
    expect(mocks.revertHunkEdit).toHaveBeenCalledWith("t1", PATH, BASELINE, CURRENT, HUNK);
  });

  it("Git HEAD 基准（不可操作）时两种操作都不落盘", () => {
    const handlers = createDiffHunkHandlers(() => ctx({ actionable: false }), vi.fn());
    handlers.onConfirmHunk(HUNK);
    handlers.onRevertHunk(HUNK);
    expect(mocks.confirmHunkEdit).not.toHaveBeenCalled();
    expect(mocks.revertHunkEdit).not.toHaveBeenCalled();
  });

  it("没有对话或改动记录时不保留", () => {
    createDiffHunkHandlers(() => ctx({ change: undefined }), vi.fn()).onConfirmHunk(HUNK);
    createDiffHunkHandlers(() => ctx({ threadId: null }), vi.fn()).onRevertHunk(HUNK);
    expect(mocks.confirmHunkEdit).not.toHaveBeenCalled();
    expect(mocks.revertHunkEdit).not.toHaveBeenCalled();
  });

  it("每次点击都读最新口径", () => {
    let current = CURRENT;
    const handlers = createDiffHunkHandlers(() => ctx({ current }), vi.fn());
    current = "a\nBB\nc\n";
    handlers.onRevertHunk(HUNK);
    expect(mocks.revertHunkEdit).toHaveBeenCalledWith("t1", PATH, BASELINE, current, HUNK);
  });
});
