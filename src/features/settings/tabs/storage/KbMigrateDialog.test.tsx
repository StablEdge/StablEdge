import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { KbMigrateDialog } from "./KbMigrateDialog";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("../../../../stores/browserOverlaySuspend", () => ({
  useSuspendBrowserViewsForOverlay: vi.fn(),
}));

describe("KbMigrateDialog", () => {
  it("uses the form modal and exposes both migration choices", () => {
    const onConfirm = vi.fn();
    render(
      <KbMigrateDialog
        oldPath="C:\\knowledge"
        newPath="D:\\knowledge"
        onCancel={vi.fn()}
        onConfirm={onConfirm}
      />,
    );

    expect(
      screen.getByRole("dialog", { name: "storage.migrate.dialogTitle" }).firstElementChild,
    ).toHaveClass("w-modal-form");

    fireEvent.click(screen.getByRole("button", { name: "storage.migrate.pathOnly" }));
    fireEvent.click(screen.getByRole("button", { name: "storage.migrate.withData" }));
    expect(onConfirm).toHaveBeenNthCalledWith(1, false);
    expect(onConfirm).toHaveBeenNthCalledWith(2, true);
  });

  it("blocks a lexically nested migration", () => {
    render(
      <KbMigrateDialog
        oldPath="C:\\knowledge"
        newPath="C:\\knowledge\\nested"
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );

    expect(screen.getByText("storage.migrate.nestedWarning")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "storage.migrate.withData" })).toBeDisabled();
  });
});
