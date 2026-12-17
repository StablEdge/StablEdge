import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { SIDEBAR_GUTTER_CLASS, SIDEBAR_GUTTER_TIGHT_CLASS } from "../../shared/ui/sidebarGutter";
import { useSidebarFloatingStore } from "../../stores/sidebarFloatingStore";
import { ChatSidebarFloatingLayer } from "./ChatSidebarFloatingLayer";
import { MainNavSidebar } from "./MainNavSidebar";
import { SIDEBAR_NAV_ROW_GAP_CLASS, SIDEBAR_NAV_ROW_HEIGHT_CLASS } from "./sidebarNavItems";

vi.mock("../../stores/browserOverlaySuspend", () => ({
  useSuspendBrowserViewsForOverlay: () => {},
}));

vi.mock("../../stores/authStore", () => ({
  useAuthStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      username: "tester",
      profile: { realName: "", nickname: "Tester", avatarUrl: "" },
      logout: vi.fn(),
    }),
}));

vi.mock("../../features/account-menu", () => ({
  AccountMenu: () => <div data-testid="account-menu" />,
}));

vi.mock("./workspaceSidebar/ChatSidebar", () => ({
  ChatSidebar: () => <div data-testid="chat-sidebar" />,
}));

function navRows(container: HTMLElement): HTMLElement[] {
  const nav = container.querySelector("nav") as HTMLElement;
  return Array.from(nav.querySelectorAll("button"));
}

beforeEach(() => {
  useSidebarFloatingStore.setState({ pinned: true, railVisible: false, hovering: false });
});

/**
 * 悬浮面板的 UI 与图标栏各写各的，但菜单必须逐行对齐。
 *
 * 行高一旦交回给内容自己撑，收起态由图标决定、展开态由文字决定，每行差两三像素，
 * 到第五个菜单项就肉眼可见地错开——这正是这条守卫要拦住的回归。
 */
describe("一级菜单在图标栏与悬浮面板之间的对齐", () => {
  it("两边的菜单行用同一份行高与行距常量", () => {
    const rail = render(
      <MainNavSidebar expanded={false} activeTab="chat" setActiveTab={vi.fn()} />,
    );
    const floating = render(<ChatSidebarFloatingLayer activeTab="chat" setActiveTab={vi.fn()} />);

    const railNav = rail.container.querySelector("nav") as HTMLElement;
    const floatingNav = floating.container.querySelector("nav") as HTMLElement;
    expect(railNav.className).toContain(SIDEBAR_NAV_ROW_GAP_CLASS);
    expect(floatingNav.className).toContain(SIDEBAR_NAV_ROW_GAP_CLASS);

    const railRows = navRows(rail.container);
    const floatingRows = navRows(floating.container);
    expect(railRows).toHaveLength(floatingRows.length);
    // 外框高度必须由这个常量钉住。行内怎么缩进高亮都行（全局 border-box，内边距不会把
    // 外框撑高），但一旦行高改回由内容决定，两边的行距立刻分道扬镳。
    for (const row of [...railRows, ...floatingRows]) {
      expect(row.className).toContain(SIDEBAR_NAV_ROW_HEIGHT_CLASS);
    }
  });

  it("悬浮卡片收窄侧栏左右留白，停靠侧栏保留默认值", () => {
    const rail = render(<MainNavSidebar expanded activeTab="chat" setActiveTab={vi.fn()} />);
    const floating = render(<ChatSidebarFloatingLayer activeTab="chat" setActiveTab={vi.fn()} />);

    const card = floating.container.querySelector("nav")?.parentElement as HTMLElement;
    expect(card.className).toContain(SIDEBAR_GUTTER_TIGHT_CLASS);
    expect(card).toHaveClass("bg-sidebar-floating", "backdrop-blur-2xl");
    expect(rail.container.querySelector("aside")?.className).not.toContain(
      SIDEBAR_GUTTER_TIGHT_CLASS,
    );

    // 两边的 nav 都读同一个变量，卡片才能一处把子树的留白关掉。
    for (const container of [rail.container, floating.container]) {
      expect((container.querySelector("nav") as HTMLElement).className).toContain(
        SIDEBAR_GUTTER_CLASS,
      );
    }
  });

  it("两边菜单项的顺序一致", () => {
    const rail = render(
      <MainNavSidebar expanded={false} activeTab="chat" setActiveTab={vi.fn()} />,
    );
    const floating = render(<ChatSidebarFloatingLayer activeTab="chat" setActiveTab={vi.fn()} />);

    const titles = navRows(rail.container).map((row) => row.getAttribute("title"));
    const labels = navRows(floating.container).map((row) => row.textContent);
    expect(labels).toEqual(titles);
  });
});
