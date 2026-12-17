import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ConfirmModal } from "./ConfirmModal";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

vi.mock("../../../stores/browserOverlaySuspend", () => ({
  useSuspendBrowserViewsForOverlay: vi.fn(),
}));

describe("ConfirmModal", () => {
  it("renders the compact danger variant and dispatches actions", () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(
      <ConfirmModal
        title="删除文件"
        message="确认删除 file.txt？"
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    );

    const dialog = screen.getByRole("dialog", { name: "删除文件" });
    expect(dialog.firstElementChild).toHaveClass("w-modal-sm");

    const confirm = screen.getByRole("button", { name: "files.menu.delete" });
    expect(confirm).toHaveClass("bg-danger");
    fireEvent.click(confirm);
    expect(onConfirm).toHaveBeenCalledOnce();

    fireEvent.click(screen.getAllByRole("button", { name: "files.menu.cancel" })[0]);
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it("supports neutral confirmation and a custom label", () => {
    render(
      <ConfirmModal
        title="移动文件"
        message="确认移动？"
        confirmLabel="移动"
        danger={false}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    expect(screen.getByRole("button", { name: "移动" })).toHaveClass("bg-brand-500");
  });

  it("disables dismissal while confirming", () => {
    const onCancel = vi.fn();
    render(
      <ConfirmModal
        title="删除文件"
        message="处理中"
        confirming
        onConfirm={vi.fn()}
        onCancel={onCancel}
      />,
    );

    expect(screen.getByRole("button", { name: "files.menu.delete" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "files.menu.cancel" })).toBeDisabled();
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.mouseDown(screen.getByRole("dialog"));
    expect(onCancel).not.toHaveBeenCalled();
  });
});
