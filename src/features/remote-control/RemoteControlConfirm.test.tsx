import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

import { RemoteControlConfirm } from "./RemoteControlConfirm";

function renderDelete(busy = false) {
  const onConfirm = vi.fn();
  const onCancel = vi.fn();
  const { unmount } = render(
    <RemoteControlConfirm
      danger
      busy={busy}
      title="channel.removeAccountConfirmTitle"
      body={<p>9fb327c879a5@im.bot</p>}
      confirmLabel="channel.removeAccount"
      onConfirm={onConfirm}
      onCancel={onCancel}
    />,
  );
  return { onConfirm, onCancel, unmount };
}

/** 底部「取消」按钮（右上角 × 的 aria-label 同名，按可见文字取）。 */
function footerCancel() {
  return screen.getByText("channel.mobile.cancel").closest("button") as HTMLButtonElement;
}

// 11-08 用户反馈：删除渠道账号要手输随机账号 ID 才能点删除，太不方便。改成普通危险确认。
describe("RemoteControlConfirm：删除渠道账号", () => {
  it("没有输入框，删除按钮一打开就能点，焦点落在「取消」上", () => {
    renderDelete();
    const dialog = screen.getByRole("dialog");
    expect(dialog.querySelector("input, textarea")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByRole("button", { name: "channel.removeAccount" })).toBeEnabled();
    expect(footerCancel()).toHaveFocus();
    // 提示文案（会删会话名单、凭据失效、无法撤销）照常显示。
    expect(dialog).toHaveTextContent("9fb327c879a5@im.bot");
  });

  it("点「删除账号」调用删除；点「取消」只关闭不删除", () => {
    const first = renderDelete();
    fireEvent.click(screen.getByRole("button", { name: "channel.removeAccount" }));
    expect(first.onConfirm).toHaveBeenCalledTimes(1);
    expect(first.onCancel).not.toHaveBeenCalled();
    first.unmount();

    const second = renderDelete();
    fireEvent.click(footerCancel());
    expect(second.onCancel).toHaveBeenCalledTimes(1);
    expect(second.onConfirm).not.toHaveBeenCalled();
  });

  it("删除进行中两个按钮都禁用", () => {
    renderDelete(true);
    expect(screen.getByRole("button", { name: "channel.removeAccount" })).toBeDisabled();
    expect(footerCancel()).toBeDisabled();
  });
});
