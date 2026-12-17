import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { NamePromptModal } from "./NamePromptModal";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("../../../stores/browserOverlaySuspend", () => ({
  useSuspendBrowserViewsForOverlay: vi.fn(),
}));

describe("NamePromptModal", () => {
  it("uses the compact modal and submits a trimmed name", () => {
    const onConfirm = vi.fn();
    render(
      <NamePromptModal
        title="新建文件夹"
        placeholder="文件夹名称"
        initial="  docs  "
        onConfirm={onConfirm}
        onCancel={vi.fn()}
      />,
    );

    expect(screen.getByRole("dialog", { name: "新建文件夹" }).firstElementChild).toHaveClass(
      "w-modal-sm",
    );
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    expect(onConfirm).toHaveBeenCalledWith("docs");
  });

  it("disables confirmation for an empty name", () => {
    render(
      <NamePromptModal
        title="重命名"
        placeholder="名称"
        initial=""
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    expect(screen.getByRole("button", { name: "files.menu.confirm" })).toBeDisabled();
  });
});
