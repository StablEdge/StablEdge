import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import { CMD } from "../../../platform/commands";
import { useChatStore } from "../../../stores/chatStore";
import {
  DEFAULT_CHAT_GROUP_ID,
  initialChatGroups,
} from "../../../stores/chatActions/chatGroupActions";
import { WorkspaceTabBar, type WorkspaceTabItem } from "../../../shared/ui/WorkspaceTabBar";
import type { ThreadLinkGroup } from "./threadLinkApi";
import { useThreadLinkStore } from "./threadLinkStore";
import { useCapsuleStore } from "./capsuleStore";
import { useMasterSlaveTabs } from "./useMasterSlaveTabs";
import { closeCapsule } from "./capsuleSync";
import { useMasterSlaveDialogStore } from "./masterSlaveDialogStore";
import { useSidebarMasterExpandStore } from "./sidebar/sidebarMasterExpandStore";
import { useQuestionStore } from "./question/questionStore";
import { makeQuestion } from "./question/questionTestFixtures";

vi.mock("./question/useMasterPendingCount", () => ({
  useMasterPendingCount: (masterId: string) =>
    useQuestionStore.getState().byMaster[masterId]?.pendingCount ?? 0,
}));

/** 宿主里没有消息的对话：切过去时 loadMessages 拿到的合法空分页。 */
const EMPTY_MESSAGES_PAGE = {
  segmentsJson: JSON.stringify([]),
  hasMore: false,
  minSeqNo: null,
  maxSeqNo: null,
  totalCount: 0,
  revision: 0,
};

// 同步启动时会经 invokeCmd 从宿主重读一次主从关系，返回和初始状态相同的组；
// 返回空列表会把 groups 清空、胶囊在点击前就被卸掉。
function hostReply(cmd: string): Promise<unknown> {
  if (cmd === CMD.THREAD_LINK_LIST) return Promise.resolve([linkGroup()]);
  if (cmd === CMD.THREAD_MESSAGES_LOAD_PAGE) return Promise.resolve(EMPTY_MESSAGES_PAGE);
  return Promise.resolve(undefined);
}
const invokeCmd = vi.fn(hostReply);
vi.mock("../../../platform/invoke", async () => {
  const actual = await vi.importActual<typeof import("../../../platform/invoke")>(
    "../../../platform/invoke",
  );
  return {
    ...actual,
    invokeCmd: (cmd: string) => invokeCmd(cmd),
    invokeCommand: (cmd: string) => invokeCmd(cmd),
  };
});
vi.mock("../../../platform/listen", async () => {
  const actual = await vi.importActual<typeof import("../../../platform/listen")>(
    "../../../platform/listen",
  );
  return { ...actual, listenHostEvent: vi.fn(() => Promise.resolve(() => undefined)) };
});

const G = DEFAULT_CHAT_GROUP_ID;
const IDS = ["m", "s1", "s2", "x"];

function linkGroup(): ThreadLinkGroup {
  return {
    master_thread_id: "m",
    master_workspace_uuid: null,
    cross_workspace: false,
    slaves: ["s1", "s2"].map((id, i) => ({
      thread_id: id,
      workspace_uuid: null,
      sort_order: i,
      created_at_ms: 1,
      cross_workspace: false,
      report_state: id === "s2" ? "error" : null,
      report_seq: 0,
      report_at_ms: null,
    })),
  };
}

function Harness() {
  const tabIds = useChatStore((s) => s.openTabIds);
  const activeId = useChatStore((s) => s.activeThreadId);
  const tabItems: WorkspaceTabItem[] = tabIds.map((id) => ({
    id,
    title: `对话 ${id}`,
    active: id === activeId,
  }));
  const ms = useMasterSlaveTabs({
    groupId: G,
    tabIds,
    activeId,
    tabItems,
    reorderTab: useChatStore.getState().reorderTab,
    closeTabInGroup: useChatStore.getState().closeTabInGroup,
  });
  return (
    <WorkspaceTabBar
      tabs={ms.tabs}
      onSelect={vi.fn()}
      onClose={ms.onClose}
      onReorder={ms.onReorder}
      merge={ms.merge}
      tabRunWrapper={ms.tabRunWrapper}
      closeTitle="关闭"
    />
  );
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  useChatStore.setState({
    _loaded: true,
    threads: IDS.map((id) => ({
      id,
      title: `对话 ${id}`,
      createdAt: 1,
      updatedAt: 1,
      workspaceUuid: null,
    })),
    openTabIds: ["x", "m", "s1"],
    activeThreadId: "x",
    ...initialChatGroups(),
    streamingByThread: {},
    completedUnreadThreadIds: [],
    segmentsByThread: {},
    subagentTabs: {},
  });
  useThreadLinkStore.setState({ groups: { m: linkGroup() }, loaded: true, notice: null });
  useCapsuleStore.setState({ records: {} });
  useQuestionStore.setState({ byMaster: {} });
  useSidebarMasterExpandStore.setState({ records: {} });
  useMasterSlaveDialogStore.getState().close();
  invokeCmd.mockImplementation(hostReply);
});

function menuIds(): (string | undefined)[] {
  return screen.getAllByTestId("slave-menu-item").map((item) => item.dataset.slaveId);
}

describe("主从胶囊", () => {
  it("未选中从对话时只显示主标签和小 ▾ 下拉按钮：不显示计数文字和状态点，可访问名仍是「2 个协作对话」", () => {
    render(<Harness />);
    const capsule = screen.getByTestId("master-capsule");
    // 11-03：整组一个外框，与普通标签同底色；不要蓝框。
    expect(capsule).toHaveClass("bg-surface-elevated", "rounded-lg");
    expect(capsule).not.toHaveClass("border-brand-border", "bg-brand-soft");
    // 用户 11-07 拍板（设计变更）：主标签图标位换成与左栏同一个网络图标，标题后不再挂「主」字徽标。
    const masterTab = capsule.querySelector<HTMLElement>('[data-workspace-tab-id="m"]');
    expect(masterTab).not.toBeNull();
    expect(within(masterTab as HTMLElement).getByTestId("network-icon")).toBeInTheDocument();
    expect(within(capsule).queryByTestId("master-badge")).not.toBeInTheDocument();
    expect(within(capsule).queryByText("主")).not.toBeInTheDocument();
    const trigger = within(capsule).getByTestId("capsule-slave-menu");
    expect(trigger.textContent?.trim()).toBe("");
    expect(trigger).toHaveAttribute("aria-label", "2 个子对话");
    expect(trigger).toHaveAttribute("title", "2 个子对话");
    expect(screen.getByRole("button", { name: "2 个子对话" })).toBe(trigger);
    expect(trigger).not.toHaveAttribute("data-active-slave");
    expect(within(trigger).queryAllByTitle(/报错|空闲|运行中|等你处理/)).toHaveLength(0);
    expect(within(trigger).queryByTestId("link-status-dots")).not.toBeInTheDocument();
    expect(within(capsule).queryByText("对话 s1")).not.toBeInTheDocument();
  });

  it("下拉按状态优先级列出全部从对话，点一行打开该从对话", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByTestId("capsule-slave-menu"));
    expect(menuIds()).toEqual(["s2", "s1"]);
    await user.click(screen.getAllByTestId("slave-menu-item")[0]);
    expect(useChatStore.getState().activeThreadId).toBe("s2");
    expect(useChatStore.getState().openTabIds).toContain("s2");
    await waitFor(() => expect(screen.queryByTestId("slave-menu")).not.toBeInTheDocument());
  });

  it("有待确定的从对话排在下拉最前，并显示其待确定数", async () => {
    const user = userEvent.setup();
    const question = makeQuestion({ source_thread_id: "s1", source_kind: "slave_agent" });
    useQuestionStore.setState({
      byMaster: { m: { questions: [question], pendingCount: 1, loaded: true } },
    });
    render(<Harness />);
    await user.click(screen.getByTestId("capsule-slave-menu"));
    expect(menuIds()).toEqual(["s1", "s2"]);
    expect(screen.getAllByTestId("slave-menu-item")[0]).toHaveTextContent("1");
  });

  it("激活从对话时它紧跟主标签，下拉按钮高亮并标出当前项", async () => {
    const user = userEvent.setup();
    useChatStore.setState({ activeThreadId: "s1" });
    render(<Harness />);
    const capsule = screen.getByTestId("master-capsule");
    expect(within(capsule).getByText("对话 s1")).toBeInTheDocument();
    const trigger = within(capsule).getByTestId("capsule-slave-menu");
    expect(trigger).toHaveAttribute("data-active-slave", "s1");
    expect(trigger).toHaveAttribute("aria-label", "2 个子对话，当前：对话 s1");
    await user.click(trigger);
    const current = screen
      .getAllByTestId("slave-menu-item")
      .find((item) => item.dataset.slaveId === "s1");
    expect(current).toHaveAttribute("aria-current", "true");
  });

  it("「全部在左栏展开」展开左栏里的这组主从", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByTestId("capsule-slave-menu"));
    await user.click(screen.getByTestId("slave-menu-expand-sidebar"));
    expect(useSidebarMasterExpandStore.getState().records.m).toEqual({
      master: true,
      group: true,
    });
  });

  it("「解除全部从属」交给确认框，记下发起的标签栏", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByTestId("capsule-slave-menu"));
    await user.click(screen.getByTestId("slave-menu-unlink-all"));
    expect(useMasterSlaveDialogStore.getState()).toMatchObject({
      ownerId: G,
      confirmUnlinkAll: "m",
    });
  });

  it("打开后焦点在第一项，方向键 / End 移动焦点，Esc 关闭", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByTestId("capsule-slave-menu"));
    const items = screen.getAllByRole("menuitem");
    await waitFor(() => expect(items[0]).toHaveFocus());
    await user.keyboard("{ArrowDown}");
    expect(items[1]).toHaveFocus();
    await user.keyboard("{End}");
    expect(screen.getByTestId("slave-menu-unlink-all")).toHaveFocus();
    await user.keyboard("{ArrowUp}");
    expect(screen.getByTestId("slave-menu-pin-expand")).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    await user.keyboard("{ArrowDown}");
    expect(items[0]).toHaveFocus();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByTestId("slave-menu")).not.toBeInTheDocument());
  });

  it("「固定展开」是开关：调 setExpanded 并关闭下拉；固定后协作对话常驻、未开的显示占位，开关显示 ✓", async () => {
    const user = userEvent.setup();
    const original = useCapsuleStore.getState().setExpanded;
    const setExpanded = vi.fn(original);
    useCapsuleStore.setState({ setExpanded });
    render(<Harness />);
    await user.click(screen.getByTestId("capsule-slave-menu"));
    const pin = screen.getByTestId("slave-menu-pin-expand");
    expect(pin).toHaveAttribute("role", "menuitemcheckbox");
    expect(pin).toHaveAttribute("aria-checked", "false");
    expect(pin).toHaveTextContent("固定展开");
    await user.click(pin);
    expect(setExpanded).toHaveBeenCalledWith("m", true);
    useCapsuleStore.setState({ setExpanded: original });
    await waitFor(() => expect(screen.queryByTestId("slave-menu")).not.toBeInTheDocument());

    const capsule = screen.getByTestId("master-capsule");
    expect(capsule).toHaveAttribute("data-expanded", "true");
    expect(within(capsule).getByText("对话 s1")).toBeInTheDocument();
    const ghost = within(capsule).getByTestId("capsule-ghost-slave");
    expect(ghost).toHaveTextContent("对话 s2");
    expect(ghost).toHaveAttribute("title", "子对话未打开，点击打开");

    await user.click(within(capsule).getByTestId("capsule-slave-menu"));
    const unpin = screen.getByTestId("slave-menu-pin-expand");
    expect(unpin).toHaveTextContent("固定展开");
    expect(unpin).toHaveAttribute("aria-checked", "true");
    expect(within(unpin).getByTestId("slave-menu-pin-check")).toBeInTheDocument();
    await user.click(unpin);
    expect(useCapsuleStore.getState().records.m?.expanded).toBeFalsy();
    expect(screen.queryByTestId("capsule-ghost-slave")).not.toBeInTheDocument();
  });

  it("固定展开时点占位打开该协作对话", async () => {
    const user = userEvent.setup();
    useCapsuleStore.setState({ records: { m: { expanded: true } } });
    render(<Harness />);
    await user.click(screen.getByTestId("capsule-ghost-slave"));
    expect(useChatStore.getState().openTabIds).toContain("s2");
    expect(useChatStore.getState().activeThreadId).toBe("s2");
  });

  it("只有主标签换成网络图标：从标签与普通标签保持原图标位，主标签不挂 trailing 徽标", () => {
    useChatStore.setState({ activeThreadId: "s1" });
    render(<Harness />);
    const tabOf = (id: string) =>
      document.querySelector<HTMLElement>(`[data-workspace-tab-id="${id}"]`) as HTMLElement;
    expect(within(tabOf("m")).getByTestId("network-icon")).toBeInTheDocument();
    expect(within(tabOf("s1")).queryByTestId("network-icon")).not.toBeInTheDocument();
    expect(within(tabOf("x")).queryByTestId("network-icon")).not.toBeInTheDocument();
    expect(screen.queryByTestId("master-badge")).not.toBeInTheDocument();
  });

  it("没有主从关系时不渲染胶囊", () => {
    useThreadLinkStore.setState({ groups: {} });
    invokeCmd.mockImplementation((cmd: string) =>
      Promise.resolve(cmd === CMD.THREAD_LINK_LIST ? [] : EMPTY_MESSAGES_PAGE),
    );
    render(<Harness />);
    expect(screen.queryByTestId("master-capsule")).not.toBeInTheDocument();
    expect(screen.getByText("对话 s1")).toBeInTheDocument();
  });

  it("关闭主标签关闭整个胶囊并记下从对话，再次打开主对话时恢复", () => {
    expect(closeCapsule(G, "m")).toBe(true);
    expect(useChatStore.getState().openTabIds).toEqual(["x"]);
    expect(useCapsuleStore.getState().records.m?.openSlaves).toEqual(["s1"]);
    expect(useThreadLinkStore.getState().groups.m).toBeDefined();

    render(<Harness />);
    useChatStore.getState().switchThread("m");
    expect(useChatStore.getState().openTabIds).toEqual(["x", "m", "s1"]);
  });
});
