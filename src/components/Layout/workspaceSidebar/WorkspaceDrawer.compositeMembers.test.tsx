import { fireEvent, render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Thread } from "../../../entities/chat/types";
import type { CompositeMemberInfo } from "../../../generated/commands";
import { useCompositeMembersShownStore } from "../../../features/chat/sidebarComposite/compositeMembersShownStore";
import { WorkspaceDrawer } from "./WorkspaceDrawer";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) =>
      ({
        "sidebar.newConversation": "新建对话",
        "sidebar.emptyThreads": "暂无对话",
        "sidebar.compositeProject": "多项目联调组",
        "sidebar.compositeShowMembers": "显示成员项目",
        "sidebar.compositeHideMembers": "隐藏成员项目",
        "thread.running": "正在运行",
        "files.status.unavailable": "不可访问",
      })[key] ?? key,
  }),
}));

vi.mock("../SidebarThreadItem", () => ({
  SidebarThreadItem: ({ thread }: { thread: Thread }) => <div>{thread.title}</div>,
}));

const GROUP_UUID = "composite-group-1";
const TOGGLE_TEST_ID = "workspace-drawer-composite-members";

const MEMBERS: CompositeMemberInfo[] = [
  {
    workspace_uuid: "member-order",
    name: "订单服务",
    path: "D:/work/order",
    kind: "local",
    ssh_profile_id: null,
    role_description: "",
  },
  {
    workspace_uuid: "member-pay",
    name: "支付网关",
    path: "/srv/pay",
    kind: "ssh",
    ssh_profile_id: "profile-1",
    role_description: "",
  },
];

const PROJECT = {
  isPinned: false,
  onTogglePin: vi.fn(),
  onRename: vi.fn(),
  onDelete: vi.fn(),
};

type DrawerProject = NonNullable<ComponentProps<typeof WorkspaceDrawer>["project"]>;

const COMPOSITE_PROJECT: DrawerProject = {
  ...PROJECT,
  composite: { members: MEMBERS, onEditMembers: vi.fn() },
};

function renderDrawer(project: DrawerProject, onToggle = vi.fn()) {
  render(
    <WorkspaceDrawer
      title="支付联调"
      expanded
      onToggle={onToggle}
      threads={[]}
      activeThreadId={null}
      onCreateThread={vi.fn()}
      onSwitch={vi.fn()}
      onDelete={vi.fn()}
      onRename={vi.fn()}
      onTogglePin={vi.fn()}
      workspaceUuid={GROUP_UUID}
      project={project}
    />,
  );
  return onToggle;
}

describe("WorkspaceDrawer 联调组小眼睛", () => {
  beforeEach(() => {
    useCompositeMembersShownStore.setState({ shown: [] });
  });

  it("抽屉展开、有成员时默认闭眼：看不到成员名", () => {
    renderDrawer(COMPOSITE_PROJECT);
    const toggle = screen.getByTestId(TOGGLE_TEST_ID);
    expect(screen.queryByText("订单服务")).toBeNull();
    expect(screen.queryByText("支付网关")).toBeNull();
    expect(toggle.querySelector(".lucide-eye-off")).not.toBeNull();
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(toggle).toHaveAttribute("aria-label", "显示成员项目");
  });

  it("点小眼睛后显示成员名、图标换成睁眼，且不触发抽屉展开 / 收起", () => {
    const onToggle = renderDrawer(COMPOSITE_PROJECT);
    const toggle = screen.getByTestId(TOGGLE_TEST_ID);
    fireEvent.click(toggle);
    expect(screen.getByText("订单服务")).toBeTruthy();
    expect(screen.getByText("支付网关")).toBeTruthy();
    expect(toggle.querySelector(".lucide-eye")).not.toBeNull();
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(toggle).toHaveAttribute("title", "隐藏成员项目");
    expect(onToggle).not.toHaveBeenCalled();
    expect(useCompositeMembersShownStore.getState().shown).toEqual([GROUP_UUID]);
  });

  it("普通项目没有小眼睛", () => {
    renderDrawer(PROJECT);
    expect(screen.queryByTestId(TOGGLE_TEST_ID)).toBeNull();
  });

  it("在小眼睛上按 Enter 不会收起抽屉", () => {
    const onToggle = renderDrawer(COMPOSITE_PROJECT);
    fireEvent.keyDown(screen.getByTestId(TOGGLE_TEST_ID), { key: "Enter" });
    expect(onToggle).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { expanded: true })).toBeTruthy();
  });
});
