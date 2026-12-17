import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ConversationHistoryMenu } from "./ConversationHistoryMenu";

const THREAD = {
  id: "thread-1",
  title: "Overlay migration",
  createdAt: Date.now(),
  updatedAt: Date.now(),
  workspaceUuid: "workspace-1",
};

describe("ConversationHistoryMenu overlay boundary", () => {
  it("portals the history menu and delegates Escape dismissal", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const { container } = render(
      <ConversationHistoryMenu
        threads={[THREAD]}
        activeThreadId={THREAD.id}
        workspaceUuid="workspace-1"
        onSelect={vi.fn()}
        onClose={onClose}
      />,
    );

    const menu = await screen.findByRole("menu");
    expect(container).not.toContainElement(menu);
    expect(document.body).toContainElement(menu);
    expect(menu.style.position).toBe("fixed");

    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("selects a thread and closes the menu", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const onClose = vi.fn();
    render(
      <ConversationHistoryMenu
        threads={[THREAD]}
        activeThreadId={null}
        workspaceUuid="workspace-1"
        onSelect={onSelect}
        onClose={onClose}
      />,
    );

    const inactiveThread = await screen.findByRole("menuitem", { name: THREAD.title });
    expect(inactiveThread).toHaveClass("text-fg-history-inactive");
    await user.click(inactiveThread);
    expect(onSelect).toHaveBeenCalledWith(THREAD.id);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
