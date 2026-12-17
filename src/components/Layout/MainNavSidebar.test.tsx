import { describe, expect, it, vi } from "vitest";
import { fireEvent, render } from "@testing-library/react";

import { MainNavSidebar } from "./MainNavSidebar";

vi.mock("../../stores/authStore", () => ({
  useAuthStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      username: "tester",
      profile: { realName: "", nickname: "Tester", avatarUrl: "" },
      logout: vi.fn(),
    }),
}));

vi.mock("../../features/account-menu", () => ({
  AccountMenu: ({ sidebarOpen }: { sidebarOpen: boolean }) => (
    <div data-testid="account-menu">{sidebarOpen ? "open-side" : "closed-side"}</div>
  ),
}));

vi.mock("./workspaceSidebar/ChatSidebar", () => ({
  ChatSidebar: () => <div>chat-sidebar</div>,
}));

describe("MainNavSidebar", () => {
  it("将远端控制作为一级页面入口", () => {
    const setActiveTab = vi.fn();
    const { getByRole } = render(
      <MainNavSidebar expanded activeTab="chat" setActiveTab={setActiveTab} />,
    );

    const inactiveItem = getByRole("button", { name: "nav.remoteControl" });
    expect(inactiveItem).toHaveClass("text-fg-history-inactive", "whitespace-nowrap");
    fireEvent.click(inactiveItem);
    expect(setActiveTab).toHaveBeenCalledWith("remote-control");
  });

  it("CI/CD 不再是一级页面入口", () => {
    const { queryByRole } = render(
      <MainNavSidebar expanded activeTab="chat" setActiveTab={vi.fn()} />,
    );
    expect(queryByRole("button", { name: "nav.cicd" })).toBeNull();
  });

  it("隐藏默认右键菜单", () => {
    const { container } = render(
      <MainNavSidebar expanded={false} activeTab="settings" setActiveTab={vi.fn()} />,
    );
    const aside = container.querySelector("aside");
    expect(aside).not.toBeNull();
    const prevented = !fireEvent.contextMenu(aside as HTMLElement, { cancelable: true });
    expect(prevented).toBe(true);
  });

  it("退成图标栏时不再渲染会话抽屉——它改由工作区上的悬浮层承载", () => {
    const { container } = render(
      <MainNavSidebar expanded={false} activeTab="chat" setActiveTab={vi.fn()} />,
    );

    expect(container.textContent).not.toContain("chat-sidebar");
    expect(container.querySelector("aside")).toHaveClass(
      "w-14",
      "shrink-0",
      "overflow-x-clip",
      "transition-[width]",
    );
  });

  it("挂载账户菜单入口", () => {
    const { getByTestId } = render(
      <MainNavSidebar expanded activeTab="chat" setActiveTab={vi.fn()} />,
    );
    expect(getByTestId("account-menu").textContent).toBe("open-side");
  });
});
