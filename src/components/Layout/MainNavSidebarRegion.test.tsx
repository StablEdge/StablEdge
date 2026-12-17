import { render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useSidebarFloatingStore } from "../../stores/sidebarFloatingStore";
import { MainNavSidebarRegion } from "./MainNavSidebarRegion";

vi.mock("./MainNavSidebar", () => ({
  MainNavSidebar: ({ expanded }: { expanded: boolean }) => (
    <div data-testid="sidebar">{expanded ? "expanded" : "rail"}</div>
  ),
}));

function setViewportWidth(width: number) {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
}

beforeEach(() => {
  useSidebarFloatingStore.setState({ pinned: false, railVisible: false, hovering: false });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("MainNavSidebarRegion", () => {
  it("宽度充裕时停靠展开，抽屉不常驻", () => {
    setViewportWidth(1600);
    const { getByTestId } = render(
      <MainNavSidebarRegion
        sidebarOpen
        expandedDockMinWidth={1276}
        activeTab="chat"
        setActiveTab={vi.fn()}
      />,
    );

    expect(getByTestId("sidebar").textContent).toBe("expanded");
    expect(useSidebarFloatingStore.getState().pinned).toBe(false);
  });

  it("宽度不够停靠时退成图标栏，抽屉保持为悬停触发", () => {
    setViewportWidth(1150);
    const { getByTestId } = render(
      <MainNavSidebarRegion
        sidebarOpen
        expandedDockMinWidth={1276}
        activeTab="chat"
        setActiveTab={vi.fn()}
      />,
    );

    // 流里那份必须退成图标栏，否则三栏拿不回宽度，让位就白做了。
    expect(getByTestId("sidebar").textContent).toBe("rail");
    expect(useSidebarFloatingStore.getState().pinned).toBe(false);
  });
});
