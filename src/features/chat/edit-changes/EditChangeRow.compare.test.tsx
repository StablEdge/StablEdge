import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EditChange } from "../../../generated/commands";

const openFileDiff = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock("../../editor/side-by-side-diff/openFileDiff", () => ({ openFileDiff }));
vi.mock("../../../platform/invoke", () => ({ invokeCmd: vi.fn(async () => null) }));
vi.mock("../../../components/Chat/chatCards/OpenInEditorMenu", () => ({
  OpenInEditorMenu: () => null,
}));

import { DIFF_BASE } from "../../editor/side-by-side-diff/constants";
import { EditChangeRow } from "./EditChangeRow";

function change(overrides: Partial<EditChange> = {}): EditChange {
  return {
    path: "D:/p/src/a.ts",
    kind: "modified",
    added: 1,
    removed: 1,
    churnAdded: 1,
    churnRemoved: 1,
    binary: false,
    ...overrides,
  };
}

function renderRow(c: EditChange) {
  render(
    <ul>
      <EditChangeRow threadId="t1" change={c} disabled={false} onUndo={vi.fn()} onKeep={vi.fn()} />
    </ul>,
  );
}

beforeEach(() => {
  openFileDiff.mockClear();
});

describe("EditChangeRow 对比入口", () => {
  it("点「对比」以本对话改动前为基准打开并排视图", () => {
    renderRow(change());
    fireEvent.click(screen.getByTestId("edit-change-compare"));
    expect(openFileDiff).toHaveBeenCalledWith("D:/p/src/a.ts", DIFF_BASE.THREAD);
  });

  it("已删除或二进制文件不提供对比", () => {
    renderRow(change({ kind: "deleted" }));
    renderRow(change({ path: "D:/p/b.png", binary: true }));
    expect(screen.queryByTestId("edit-change-compare")).toBeNull();
  });
});
