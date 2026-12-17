/**
 * 标题栏里的浮层再打开 AppModal（如消息浮层里的审批确认）：弹窗 portal 到 body，DOM 上不在标题栏的
 * 窗口控件标记里面，但 React 合成事件仍沿组件树冒到标题栏的拖拽处理器。弹窗根节点必须自带标记，
 * 否则在弹窗里按下鼠标会被当成拖窗口——Windows 上拖拽夺走鼠标捕获，确认按钮的 click 根本不触发。
 */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeMock = vi.hoisted(() => vi.fn());

vi.mock("../../platform/invoke", () => ({ invokeCommand: invokeMock }));
vi.mock("../../stores/browserOverlaySuspend", () => ({
  useSuspendBrowserViewsForOverlay: vi.fn(),
}));

import { CustomTitlebar } from "../../components/chrome/CustomTitlebar";
import { CMD } from "../../platform/commands";
import { AppModal, AppModalFooter, AppModalHeader } from "./AppModal";
import { TitlebarPanelShell } from "./TitlebarPanelShell";

const onConfirm = vi.fn();

function TitlebarWithPanelModal() {
  const [open, setOpen] = useState(false);
  const [modal, setModal] = useState(false);
  return (
    <CustomTitlebar
      variant="solid"
      rightContent={
        <div data-window-control="true">
          <TitlebarPanelShell
            open={open}
            onOpenChange={setOpen}
            ariaLabel="panel"
            trigger={({ ref, getReferenceProps }) => (
              <button {...getReferenceProps()} ref={ref} type="button">
                Messages
              </button>
            )}
          >
            <button type="button" onClick={() => setModal(true)}>
              approve
            </button>
            {modal ? (
              <AppModal variant="compact" onClose={() => setModal(false)}>
                <AppModalHeader title="confirm-title" />
                <AppModalFooter>
                  <button type="button" onClick={onConfirm}>
                    confirm
                  </button>
                </AppModalFooter>
              </AppModal>
            ) : null}
          </TitlebarPanelShell>
        </div>
      }
    />
  );
}

const dragged = () => invokeMock.mock.calls.some(([name]) => name === CMD.WINDOW_START_DRAGGING);

describe("titlebar panel → modal", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    invokeMock.mockResolvedValue(true);
    onConfirm.mockClear();
  });

  it("pressing inside the modal never starts a window drag and the panel stays open", async () => {
    const user = userEvent.setup();
    render(<TitlebarWithPanelModal />);
    await user.click(screen.getByRole("button", { name: "Messages" }));
    await user.click(await screen.findByRole("button", { name: "approve" }));
    await user.click(await screen.findByRole("button", { name: "confirm" }));
    expect(onConfirm).toHaveBeenCalledOnce();
    expect(dragged()).toBe(false);
    await waitFor(() => expect(screen.getByRole("dialog", { name: "panel" })).toBeInTheDocument());
  });
});
