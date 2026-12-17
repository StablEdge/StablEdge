import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CloseConfirmDialog } from "./CloseConfirmDialog";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("../../stores/browserOverlaySuspend", () => ({
  useSuspendBrowserViewsForOverlay: vi.fn(),
}));

describe("CloseConfirmDialog", () => {
  it("uses the compact modal and preserves the selected close behavior", () => {
    const onChoose = vi.fn();
    render(<CloseConfirmDialog onChoose={onChoose} onCancel={vi.fn()} />);

    expect(screen.getByRole("dialog", { name: "closeDialog.title" }).firstElementChild).toHaveClass(
      "w-modal-sm",
    );

    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: /closeDialog\.exit\.title/ }));
    expect(onChoose).toHaveBeenCalledWith("exit", true);
  });

  it("closes with Escape", () => {
    const onCancel = vi.fn();
    render(<CloseConfirmDialog onChoose={vi.fn()} onCancel={onCancel} />);

    fireEvent.keyDown(document, { key: "Escape" });
    expect(onCancel).toHaveBeenCalledOnce();
  });
});
