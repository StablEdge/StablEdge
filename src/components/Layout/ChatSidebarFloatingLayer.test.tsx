import { fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useSidebarFloatingStore } from "../../stores/sidebarFloatingStore";
import { ChatSidebarFloatingLayer } from "./ChatSidebarFloatingLayer";

const suspendCalls: boolean[] = [];

vi.mock("../../stores/browserOverlaySuspend", () => ({
  useSuspendBrowserViewsForOverlay: (active: boolean) => {
    suspendCalls.push(active);
  },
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

function renderLayer(setActiveTab = vi.fn()) {
  return render(<ChatSidebarFloatingLayer activeTab="chat" setActiveTab={setActiveTab} />);
}

beforeEach(() => {
  useSidebarFloatingStore.setState({ pinned: false, railVisible: false, hovering: false });
});

afterEach(() => {
  suspendCalls.length = 0;
});

describe("ChatSidebarFloatingLayer", () => {
  it("未打开时不渲染，也不挂起浏览器子视图", () => {
    const { queryByTestId } = renderLayer();

    expect(queryByTestId("chat-sidebar")).toBeNull();
    expect(suspendCalls.at(-1)).toBe(false);
  });

  it("补齐图标栏放不下的部分：菜单文字与会话列表，不重复用户栏", () => {
    useSidebarFloatingStore.setState({ pinned: true });
    const setActiveTab = vi.fn();
    const { container, getByRole, getByTestId, queryByTestId } = renderLayer(setActiveTab);

    expect(getByTestId("chat-sidebar")).not.toBeNull();
    // 图标栏底部那颗头像一直露在外面，点它就能开账户菜单。
    expect(queryByTestId("account-menu")).toBeNull();

    // 一级菜单要带文字（展开态），并且照常能切页。
    fireEvent.click(getByRole("button", { name: "nav.remoteControl" }));
    expect(setActiveTab).toHaveBeenCalledWith("remote-control");

    // 图标归紧贴左侧的图标栏所有，悬浮面板在同一水平线上不再画第二遍。
    const nav = container.querySelector("nav") as HTMLElement;
    expect(nav.querySelector("svg")).toBeNull();
  });

  it("选中高亮比菜单行小一圈，四边留白一致", () => {
    useSidebarFloatingStore.setState({ pinned: true });
    const { container } = renderLayer();

    const row = container.querySelector("nav")?.querySelector("button") as HTMLElement;
    // 行的外框仍是 h-10，缩进只发生在里面：外框一变，和左侧图标栏的逐行对齐就断了。
    expect(row.className).toContain("h-10");
    expect(row.className).toContain("py-1");

    // 被点亮的是内层那块，不是整行。
    const highlight = row.firstElementChild as HTMLElement;
    expect(highlight.className).toContain("rounded-lg");
    expect(highlight.className).toContain("bg-surface-active");
  });

  it("渲染成与工作区容器同款的圆角灰底卡片，并挂起浏览器子视图", () => {
    useSidebarFloatingStore.setState({ pinned: true });
    const { container } = renderLayer();

    // 内嵌浏览器是原生子 WebView，会顶在 DOM 之上；打开期间必须挂起。
    expect(suspendCalls.at(-1)).toBe(true);

    // 叠在内容列上，并与页面容器的上下边缘直接对齐。
    const layer = container.firstElementChild as HTMLElement;
    expect(layer.className).toContain("absolute");
    expect(layer.className).not.toContain("pb-2");
    // 外层不吃指针事件，卡片旁边的工作区照常可点。
    expect(layer.className).toContain("pointer-events-none");

    const card = layer.firstElementChild as HTMLElement;
    expect(card.className).toContain("rounded-lg");
    expect(card.className).toContain("bg-sidebar-floating");
    expect(card.className).toContain("backdrop-blur-2xl");
    expect(card.className).toContain("border-line");
    expect(card.className).toContain("pointer-events-auto");
  });

  it("悬停在图标栏上划出的悬浮层同样渲染", () => {
    useSidebarFloatingStore.setState({ railVisible: true, hovering: true });
    const { getByTestId } = renderLayer();

    expect(getByTestId("chat-sidebar")).not.toBeNull();
  });
});
