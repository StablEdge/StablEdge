import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PreviewConfirmDialog } from "./PreviewConfirmDialog";

const FIRST = "first acknowledgement";
const SECOND = "second acknowledgement";
const CONFIRM = "confirm";

function dialog(acknowledgement: string[]) {
  return (
    <PreviewConfirmDialog
      title="title"
      cancelLabel="cancel"
      confirmLabel={CONFIRM}
      acknowledgement={acknowledgement}
      onCancel={vi.fn()}
      onConfirm={vi.fn()}
    >
      <p>body</p>
    </PreviewConfirmDialog>
  );
}

function renderDialog() {
  const view = render(dialog([FIRST, SECOND]));
  return {
    rerender: view.rerender,
    confirm: screen.getByRole("button", { name: CONFIRM }),
    first: screen.getByRole("checkbox", { name: FIRST }),
    second: screen.getByRole("checkbox", { name: SECOND }),
  };
}

describe("PreviewConfirmDialog · acknowledgements", () => {
  // 第二次勾选时状态更新常被延后执行：若在更新函数里才读 `event.target.checked`，读到的是
  // React 已还原的旧值，勾了也不算（插件安装审阅框「覆盖重装」勾上后按钮仍禁用）。
  it("enables confirm only after every acknowledgement is checked, in any order", () => {
    const { confirm, first, second } = renderDialog();
    expect(confirm).toBeDisabled();
    fireEvent.click(second);
    expect(second).toBeChecked();
    expect(confirm).toBeDisabled();
    fireEvent.click(first);
    expect(first).toBeChecked();
    expect(confirm).toBeEnabled();
  });

  // 挂载时不再有「清空勾选」的 effect：它曾晚于第一次勾选执行，把刚勾的清掉（负载高时间歇红）。
  it("keeps checks made right after mount and across re-renders with the same text", () => {
    const { confirm, first, second, rerender } = renderDialog();
    fireEvent.click(first);
    rerender(dialog([FIRST, SECOND]));
    expect(screen.getByRole("checkbox", { name: FIRST })).toBeChecked();
    fireEvent.click(second);
    expect(confirm).toBeEnabled();
  });

  it("clears every check when the acknowledgement text changes", () => {
    const { first, second, rerender } = renderDialog();
    fireEvent.click(first);
    fireEvent.click(second);
    rerender(dialog([FIRST, "changed acknowledgement"]));
    expect(screen.getByRole("checkbox", { name: FIRST })).not.toBeChecked();
    expect(screen.getByRole("button", { name: CONFIRM })).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: FIRST }));
    fireEvent.click(screen.getByRole("checkbox", { name: "changed acknowledgement" }));
    expect(screen.getByRole("button", { name: CONFIRM })).toBeEnabled();
  });

  it("disables confirm again when an acknowledgement is unchecked", () => {
    const { confirm, first, second } = renderDialog();
    fireEvent.click(first);
    fireEvent.click(second);
    expect(confirm).toBeEnabled();
    fireEvent.click(first);
    expect(first).not.toBeChecked();
    expect(confirm).toBeDisabled();
  });
});
