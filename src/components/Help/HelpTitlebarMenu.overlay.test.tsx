import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { HelpTitlebarMenu } from "./HelpTitlebarMenu";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

describe("HelpTitlebarMenu overlay", () => {
  it("通过 portal 展开并由统一 shell 处理 Escape", async () => {
    render(
      <div data-testid="host">
        <HelpTitlebarMenu
          menuHighlighted={false}
          onOpenHelpPage={vi.fn()}
          onStartUsageGuide={vi.fn()}
          onOpenAbout={vi.fn()}
        />
      </div>,
    );

    const trigger = screen.getByTestId("help-titlebar-menu");
    fireEvent.click(trigger);

    const menu = screen.getByRole("menu");
    expect(screen.getByTestId("host")).not.toContainElement(menu);
    expect(menu.style.position).toBe("fixed");
    expect(menu.dataset.overlayPlacement).toMatch(/^(top|bottom)-start$/);

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
  });
});
