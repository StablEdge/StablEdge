import { beforeEach, describe, expect, it, vi } from "vitest";

import type { EditChange } from "../../generated/commands";

const mocks = vi.hoisted(() => ({
  closeTab: vi.fn(),
  setContent: vi.fn(),
  save: vi.fn().mockResolvedValue(undefined),
  keep: vi.fn().mockResolvedValue(undefined),
  undo: vi.fn(),
  setBaseline: vi.fn().mockResolvedValue(undefined),
  scheduleRefresh: vi.fn(),
  scheduleFileMutationRefresh: vi.fn(),
}));

vi.mock("../../platform/invoke", () => ({
  CommandError: { is: () => false },
}));
vi.mock("../../stores/editorStore", () => ({
  useEditorStore: {
    getState: () => ({
      closeTab: mocks.closeTab,
      setContent: mocks.setContent,
      save: mocks.save,
    }),
  },
}));
vi.mock("../../stores/editChangesStore", () => ({
  useEditChangesStore: {
    getState: () => ({
      keep: mocks.keep,
      undo: mocks.undo,
      setBaseline: mocks.setBaseline,
      scheduleRefresh: mocks.scheduleRefresh,
    }),
  },
}));
vi.mock("../../stores/streamHandlers/fileRefresh", () => ({
  scheduleFileMutationRefresh: mocks.scheduleFileMutationRefresh,
}));

import {
  confirmAllFileEdits,
  confirmHunkEdit,
  revertAllFileEdits,
  revertHunkEdit,
} from "./hunkActions";
import { computeHunks } from "./gitHunks";

const recorded = "D:\\ws\\a.ts";

function change(kind: EditChange["kind"]): EditChange {
  return {
    path: recorded,
    kind,
    added: 1,
    removed: 1,
    churnAdded: 1,
    churnRemoved: 1,
    binary: false,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.undo.mockResolvedValue({ restored: 1, failed: [] });
});

describe("confirmHunkEdit", () => {
  it("把基线换成只含这一块改动的内容，不碰 git", async () => {
    const baseline = "a\nb\nc\n";
    const current = "A\nb\nC\n";
    const hunks = computeHunks(baseline, current);
    expect(hunks).toHaveLength(2);

    await expect(
      confirmHunkEdit("t1", change("modified"), baseline, current, hunks[0]),
    ).resolves.toBe("A\nb\nc\n");

    expect(mocks.setBaseline).toHaveBeenCalledWith("t1", recorded, "A\nb\nc\n");
  });
});

describe("confirmAllFileEdits", () => {
  it("只保留这个文件在本对话里的改动", async () => {
    await expect(confirmAllFileEdits("t1", change("modified"))).resolves.toBe(true);
    expect(mocks.keep).toHaveBeenCalledWith("t1", [recorded]);
  });
});

describe("revertAllFileEdits", () => {
  it("本对话新建的文件撤销后关闭标签", async () => {
    await expect(revertAllFileEdits("t1", change("created"), "d:/ws/a.ts")).resolves.toBe(true);
    expect(mocks.undo).toHaveBeenCalledWith("t1", [recorded]);
    expect(mocks.closeTab).toHaveBeenCalledWith("d:/ws/a.ts");
  });

  it("写回失败时报告失败且不关标签", async () => {
    mocks.undo.mockResolvedValue({ restored: 0, failed: [recorded] });
    await expect(revertAllFileEdits("t1", change("modified"), recorded)).resolves.toBe(false);
    expect(mocks.closeTab).not.toHaveBeenCalled();
  });
});

describe("revertHunkEdit", () => {
  it("把这一块换回基线后保存，并刷新改动汇总", async () => {
    const baseline = "a\nb\n";
    const current = "A\nb\n";
    const [hunk] = computeHunks(baseline, current);

    await revertHunkEdit("t1", recorded, baseline, current, hunk);

    expect(mocks.setContent).toHaveBeenCalledWith(recorded, "a\nb\n");
    expect(mocks.save).toHaveBeenCalledWith(recorded);
    expect(mocks.scheduleRefresh).toHaveBeenCalledWith("t1");
  });
});
