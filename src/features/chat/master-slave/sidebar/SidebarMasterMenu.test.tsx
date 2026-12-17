import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { i18n, initI18n } from "../../../../i18n";
import type { Thread } from "../../../../entities/chat/types";
import { useChatStore } from "../../../../stores/chatStore";
import { SidebarThreadList } from "../../../../components/Layout/workspaceSidebar/SidebarThreadList";
import type { ThreadLinkGroup } from "../threadLinkApi";
import { indexGroups } from "../threadLinkModel";
import { useThreadLinkStore } from "../threadLinkStore";
import { useMasterSlaveDialogStore } from "../masterSlaveDialogStore";
import { groupThreadsByLink } from "./groupThreadsByLink";
import { SidebarLinkContext } from "./sidebarLinkContext";
import { useSidebarMasterExpandStore } from "./sidebarMasterExpandStore";
import { useQuestionStore } from "../question/questionStore";

vi.mock("../../../../platform/invoke", async () => {
  const actual = await vi.importActual<typeof import("../../../../platform/invoke")>(
    "../../../../platform/invoke",
  );
  return {
    ...actual,
    invokeCmd: vi.fn(() => Promise.resolve([])),
    invokeCommand: vi.fn(() => Promise.resolve([])),
  };
});

const FOCUSED_GROUP = "g-focused";

function thread(id: string, updatedAt: number): Thread {
  return { id, title: `对话${id}`, createdAt: 0, updatedAt, workspaceUuid: "ws-a" };
}

const LINK: ThreadLinkGroup = {
  master_thread_id: "m",
  master_workspace_uuid: "ws-a",
  cross_workspace: false,
  slaves: [
    {
      thread_id: "s",
      workspace_uuid: "ws-a",
      sort_order: 0,
      created_at_ms: 0,
      cross_workspace: false,
      report_state: null,
      report_seq: 0,
      report_at_ms: null,
    },
  ],
};

const rowProps = {
  activeThreadId: null,
  onSwitch: vi.fn(),
  onDelete: vi.fn(),
  onRename: vi.fn(),
  onTogglePin: vi.fn(),
};

function renderSidebar() {
  const threads = [thread("m", 3), thread("s", 2), thread("x", 1)];
  const groups = indexGroups([LINK]);
  useChatStore.setState({ threads, focusedChatGroupId: FOCUSED_GROUP });
  useThreadLinkStore.setState({ groups, loaded: true, notice: null });
  const view = groupThreadsByLink(threads, groups);
  render(
    <SidebarLinkContext.Provider
      value={{ groups, activity: view.activity, projectName: () => undefined }}
    >
      <SidebarThreadList threads={view.visibleThreads} rowProps={rowProps} emptyText="空" />
    </SidebarLinkContext.Provider>,
  );
}

function openMenu(threadId: string): HTMLElement {
  const row = screen
    .getAllByTestId("sidebar-thread-item")
    .find((el) => el.dataset.threadId === threadId);
  if (!row) throw new Error(`missing row ${threadId}`);
  fireEvent.contextMenu(row, { clientX: 40, clientY: 60 });
  return screen.getByRole("menu");
}

function menuLabels(menu: HTMLElement): string[] {
  return within(menu)
    .getAllByRole("menuitem")
    .map((item) => item.textContent ?? "");
}

/** 按 key 取文案：界面改名只动 value，断言不跟着改。 */
function menuText(key: "promote" | "unlink" | "unlinkAll" | "linkTo"): string {
  return i18n.t(`masterSlave.menu.${key}`, { ns: "chat" });
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  useSidebarMasterExpandStore.setState({ records: { m: { master: true } } });
  useQuestionStore.setState({ byMaster: {} });
  useMasterSlaveDialogStore.getState().close();
});

describe("左栏对话行右键菜单的主从项", () => {
  it("主对话行可解除全部关联，不能再挂到别的主对话下", () => {
    renderSidebar();
    const labels = menuLabels(openMenu("m"));
    expect(labels).toContain(menuText("unlinkAll"));
    expect(labels).not.toContain(menuText("linkTo"));
    expect(labels).not.toContain(menuText("unlink"));
  });

  it("挂在主对话下的对话行可解除关联、可改设为主对话", () => {
    renderSidebar();
    const labels = menuLabels(openMenu("s"));
    expect(labels).toContain(menuText("unlink"));
    expect(labels).toContain(menuText("promote"));
    expect(labels).not.toContain(menuText("unlinkAll"));
  });

  it("普通对话行可挂到主对话下，点击后按右键坐标交给聚焦的标签栏弹选择列表", async () => {
    renderSidebar();
    const menu = openMenu("x");
    expect(menuLabels(menu)).toContain(menuText("linkTo"));
    await userEvent.click(within(menu).getByRole("menuitem", { name: menuText("linkTo") }));
    await waitFor(() =>
      expect(useMasterSlaveDialogStore.getState().linkPicker).toEqual({
        threadId: "x",
        x: 40,
        y: 60,
      }),
    );
    expect(useMasterSlaveDialogStore.getState().ownerId).toBe(FOCUSED_GROUP);
  });

  it("主对话行点击解除全部关联会调用 askUnlinkAll", async () => {
    const original = useMasterSlaveDialogStore.getState().askUnlinkAll;
    const askUnlinkAll = vi.fn();
    useMasterSlaveDialogStore.setState({ askUnlinkAll });
    onTestFinished(() => useMasterSlaveDialogStore.setState({ askUnlinkAll: original }));
    renderSidebar();
    const menu = openMenu("m");
    await userEvent.click(within(menu).getByRole("menuitem", { name: menuText("unlinkAll") }));
    await waitFor(() => expect(askUnlinkAll).toHaveBeenCalledWith(FOCUSED_GROUP, "m"));
  });
});
