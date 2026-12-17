import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SIDEBAR_DRAWER_BODY_CLASS } from "./constants";
import { WorkspaceDrawer } from "./WorkspaceDrawer";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const PROJECT = { isPinned: false, onTogglePin: vi.fn(), onRename: vi.fn(), onDelete: vi.fn() };

function drawer(expanded: boolean) {
  return (
    <WorkspaceDrawer
      title="island"
      expanded={expanded}
      onToggle={vi.fn()}
      threads={[]}
      activeThreadId={null}
      onSwitch={vi.fn()}
      onDelete={vi.fn()}
      onRename={vi.fn()}
      onTogglePin={vi.fn()}
      project={PROJECT}
    />
  );
}

describe("项目展开后的上下留空（用户 11-08 14:51）", () => {
  it("展开时内容容器上下各留一档（py-1），收起时不留", async () => {
    const { rerender } = render(drawer(false));
    expect(screen.queryByTestId("workspace-drawer-body")).toBeNull();
    rerender(drawer(true));
    expect(screen.getByTestId("workspace-drawer-body")).toHaveClass("py-1");
    expect(SIDEBAR_DRAWER_BODY_CLASS.split(" ")).toContain("py-1");
    rerender(drawer(false));
    // 收起：Collapse 播完动画即卸载内容，留空跟着消失。
    await waitFor(() => expect(screen.queryByTestId("workspace-drawer-body")).toBeNull());
  });
});
