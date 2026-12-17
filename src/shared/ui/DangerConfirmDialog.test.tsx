// @vitest-environment jsdom
/**
 * 不可恢复操作的统一确认框（L13）：默认焦点在「取消」、Esc 等于取消、确认才执行、进行中禁用。
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import { DangerConfirmDialog, type DangerConfirmDialogProps } from "./DangerConfirmDialog";

function renderDialog(props: Partial<DangerConfirmDialogProps> = {}) {
  const onConfirm = vi.fn();
  const onCancel = vi.fn();
  render(
    <DangerConfirmDialog
      title="立即清理过期的产出文件？"
      body="删除 30 天前的 Agent 产出文件。"
      unaffected="对话记录、聊天附件和插件数据不受影响。"
      confirmLabel="清理"
      onConfirm={onConfirm}
      onCancel={onCancel}
      {...props}
    />,
  );
  return { onConfirm, onCancel };
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

describe("DangerConfirmDialog", () => {
  it("标题是问句，正文依次写删什么、「不能恢复。」、什么不受影响", () => {
    renderDialog();
    const dialog = screen.getByRole("dialog", { name: "立即清理过期的产出文件？" });
    expect(within(dialog).getByText("删除 30 天前的 Agent 产出文件。")).toBeInTheDocument();
    expect(within(dialog).getByText("不能恢复。")).toBeInTheDocument();
    expect(within(dialog).getByText("对话记录、聊天附件和插件数据不受影响。")).toBeInTheDocument();
    // 只有「取消」和动作两个按钮，没有右上角关闭钮。
    expect(
      within(dialog)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["取消", "清理"]);
    expect(within(dialog).getByRole("button", { name: "清理" })).toHaveClass("bg-danger");
  });

  it("irreversible=false 时不单独写「不能恢复。」", () => {
    renderDialog({ irreversible: false });
    expect(screen.queryByText("不能恢复。")).not.toBeInTheDocument();
  });

  it("默认焦点在「取消」", async () => {
    renderDialog();
    await waitFor(() => expect(screen.getByRole("button", { name: "取消" })).toHaveFocus());
  });

  it("Esc 等于取消，不会确认", () => {
    const { onConfirm, onCancel } = renderDialog();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("点「取消」只取消；点动作按钮才调用 onConfirm", () => {
    const { onConfirm, onCancel } = renderDialog();
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "清理" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("busy 时两个按钮都禁用，Esc 也关不掉", () => {
    const { onConfirm, onCancel } = renderDialog({ busy: true });
    expect(screen.getByRole("button", { name: "取消" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "清理" })).toBeDisabled();
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "清理" }));
    expect(onCancel).not.toHaveBeenCalled();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("失败原因显示在按钮上方；自定义取消文案生效", () => {
    renderDialog({ error: "磁盘被占用", cancelLabel: "先不删" });
    expect(screen.getByRole("alert")).toHaveTextContent("磁盘被占用");
    expect(screen.getByRole("button", { name: "先不删" })).toBeInTheDocument();
  });
});
