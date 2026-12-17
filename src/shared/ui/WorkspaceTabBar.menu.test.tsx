import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { WorkspaceTabBar, type WorkspaceTabItem } from "./WorkspaceTabBar";

const tabs: WorkspaceTabItem[] = [
  { id: "a", title: "A", active: true },
  { id: "b", title: "B", active: false, pinned: true },
];

function renderBar() {
  const onClose = vi.fn();
  const onUnpin = vi.fn();
  const onTabContextMenu = vi.fn();
  render(
    <WorkspaceTabBar
      tabs={tabs}
      onSelect={vi.fn()}
      onClose={onClose}
      onUnpin={onUnpin}
      onTabContextMenu={onTabContextMenu}
      closeTitle="Close"
      unpinTitle="Unpin"
    />,
  );
  return { onClose, onUnpin, onTabContextMenu };
}

describe("WorkspaceTabBar middle-click and context menu", () => {
  it("middle-click closes unpinned tabs only", () => {
    const { onClose } = renderBar();
    fireEvent(screen.getByText("A"), new MouseEvent("auxclick", { bubbles: true, button: 1 }));
    expect(onClose).toHaveBeenCalledWith("a");
    fireEvent(screen.getByText("B"), new MouseEvent("auxclick", { bubbles: true, button: 1 }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("right-click reports the tab and pointer position", () => {
    const { onTabContextMenu } = renderBar();
    fireEvent.contextMenu(screen.getByText("A"), { clientX: 12, clientY: 34 });
    expect(onTabContextMenu).toHaveBeenCalledWith("a", { x: 12, y: 34 });
  });

  it("pinned tabs show an unpin button instead of close", () => {
    const { onUnpin, onClose } = renderBar();
    fireEvent.click(screen.getByTestId("workspace-tab-unpin"));
    expect(onUnpin).toHaveBeenCalledWith("b");
    expect(onClose).not.toHaveBeenCalled();
  });
});
