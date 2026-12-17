import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { EditorFileToolbar } from "./EditorFileToolbar";
import type { FileEditorTab } from "../../stores/editorStore";

vi.mock("../../platform/invoke", () => ({
  invokeCmd: vi.fn(async () => undefined),
  CommandError: { is: () => false },
}));

const TAB = {
  path: "/ws/a.html",
  name: "a.html",
  fileKind: "text",
  dirty: false,
  saving: false,
  readOnly: false,
  loading: false,
} as unknown as FileEditorTab;

function renderToolbar(canConfirmAll: boolean) {
  const handlers = { onConfirmAll: vi.fn(), onRevertAll: vi.fn() };
  render(
    <EditorFileToolbar
      fileActive={TAB}
      viewMode="preview"
      canConfirmAll={canConfirmAll}
      confirmingAll={false}
      revertingAll={false}
      onViewModeChange={() => undefined}
      onPreviewInBrowser={() => undefined}
      onPreviewInBrowserToSide={() => undefined}
      onRevert={() => undefined}
      onConfirmAll={handlers.onConfirmAll}
      onRevertAll={handlers.onRevertAll}
      onSave={() => undefined}
    />,
  );
  return handlers;
}

describe("EditorFileToolbar · 待审黄条", () => {
  it("没有待审改动：不出黄条，「对比」留在工具条上", () => {
    renderToolbar(false);
    expect(screen.queryByTestId("editor-review-strip")).toBeNull();
    expect(screen.getAllByTestId("editor-diff-toggle")).toHaveLength(1);
  });

  it("有待审改动：对比 / 撤销全部 / 保留全部都在黄条里，工具条上不再重复", () => {
    const handlers = renderToolbar(true);
    const strip = screen.getByTestId("editor-review-strip");
    const diffs = screen.getAllByTestId("editor-diff-toggle");
    expect(diffs).toHaveLength(1);
    expect(strip).toContainElement(diffs[0]);
    const buttons = Array.from(strip.querySelectorAll("button"));
    expect(buttons).toHaveLength(3);
    fireEvent.click(buttons[1]);
    fireEvent.click(buttons[2]);
    expect(handlers.onRevertAll).toHaveBeenCalledTimes(1);
    expect(handlers.onConfirmAll).toHaveBeenCalledTimes(1);
  });
});
