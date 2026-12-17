import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { TitlebarPanelShell } from "./TitlebarPanelShell";
import { TITLEBAR_PANEL_WIDTH_CLASS } from "./titlebarPanelConstants";

vi.mock("../../stores/browserOverlaySuspend", () => ({
  useSuspendBrowserViewsForOverlay: vi.fn(),
}));

function Harness() {
  const [open, setOpen] = useState(false);
  return (
    <TitlebarPanelShell
      open={open}
      onOpenChange={setOpen}
      ariaLabel="panel"
      trigger={({ ref, getReferenceProps }) => (
        <button type="button" ref={ref} {...getReferenceProps()}>
          trigger
        </button>
      )}
    >
      <button type="button">content</button>
    </TitlebarPanelShell>
  );
}

describe("TitlebarPanelShell", () => {
  it("renders only the trigger while closed", () => {
    render(<Harness />);
    expect(screen.getByRole("button", { name: "trigger" })).toBeInTheDocument();
    expect(screen.queryByText("content")).not.toBeInTheDocument();
  });

  it("opens with the shared width and window-control flag, closes on Escape", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const trigger = screen.getByRole("button", { name: "trigger" });
    await user.click(trigger);

    const panel = await screen.findByLabelText("panel");
    expect(panel).toHaveClass(TITLEBAR_PANEL_WIDTH_CLASS);
    expect(panel).toHaveAttribute("data-window-control", "true");

    screen.getByRole("button", { name: "content" }).focus();
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByLabelText("panel")).not.toBeInTheDocument();
      expect(trigger).toHaveFocus();
    });
  });
});
