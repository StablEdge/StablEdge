import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../../i18n";
import type { Thread } from "../../../../entities/chat/types";
import { useChatStore } from "../../../../stores/chatStore";
import { SidebarThreadList } from "../../../../components/Layout/workspaceSidebar/SidebarThreadList";
import type { ThreadLinkGroup } from "../threadLinkApi";
import { indexGroups } from "../threadLinkModel";
import { groupThreadsByLink } from "./groupThreadsByLink";
import { SidebarLinkContext, type SidebarLinkContextValue } from "./sidebarLinkContext";
import { MasterSlaveGroupRow } from "./MasterSlaveGroupRow";
import { useSidebarMasterExpandStore } from "./sidebarMasterExpandStore";
import { useQuestionStore } from "../question/questionStore";
import {
  SIDEBAR_LINK_TOGGLE_CLOSED_CLASS,
  SIDEBAR_LINK_TOGGLE_OPEN_CLASS,
  SIDEBAR_SLAVE_INDENT_CLASS,
} from "../constants";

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

function thread(id: string, updatedAt: number, extra: Partial<Thread> = {}): Thread {
  return { id, title: `对话${id}`, createdAt: 0, updatedAt, workspaceUuid: "ws-a", ...extra };
}

function group(
  master: string,
  slaves: string[],
  opts: { cross?: boolean; error?: string } = {},
): ThreadLinkGroup {
  return {
    master_thread_id: master,
    master_workspace_uuid: "ws-a",
    cross_workspace: opts.cross ?? false,
    slaves: slaves.map((id, index) => ({
      thread_id: id,
      workspace_uuid: opts.cross ? "ws-b" : "ws-a",
      sort_order: index,
      created_at_ms: 0,
      cross_workspace: opts.cross ?? false,
      report_state: id === opts.error ? "error" : null,
      report_seq: 0,
      report_at_ms: null,
    })),
  };
}

const rowProps = {
  activeThreadId: null,
  onSwitch: vi.fn(),
  onDelete: vi.fn(),
  onRename: vi.fn(),
  onTogglePin: vi.fn(),
};

function contextFor(threads: Thread[], list: ThreadLinkGroup[]): SidebarLinkContextValue {
  const groups = indexGroups(list);
  const view = groupThreadsByLink(threads, groups);
  const names: Record<string, string> = { "ws-a": "项目A", "ws-b": "项目B" };
  return {
    groups,
    activity: view.activity,
    projectName: (uuid) => (uuid ? names[uuid] : undefined),
  };
}

function rowIds(): string[] {
  return screen.getAllByTestId("sidebar-thread-item").map((el) => el.dataset.threadId ?? "");
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  useSidebarMasterExpandStore.setState({ records: {} });
  useQuestionStore.setState({ byMaster: {} });
});

function renderList(threads: Thread[], list: ThreadLinkGroup[]) {
  useChatStore.setState({ threads });
  const ctx = contextFor(threads, list);
  return render(
    <SidebarLinkContext.Provider value={ctx}>
      <SidebarThreadList
        threads={groupThreadsByLink(threads, ctx.groups).visibleThreads}
        rowProps={rowProps}
        emptyText="空"
      />
    </SidebarLinkContext.Provider>,
  );
}

describe("左栏同项目主对话", () => {
  it("主对话排在置顶对话之前，从对话默认收起且不在根层重复", async () => {
    const threads = [
      thread("p", 100, { isPinned: true }),
      thread("m", 1),
      thread("s", 50),
      thread("x", 10),
    ];
    useChatStore.setState({ threads });
    const ctx = contextFor(threads, [group("m", ["s"])]);
    const visible = groupThreadsByLink(threads, ctx.groups).visibleThreads;
    render(
      <SidebarLinkContext.Provider value={ctx}>
        <SidebarThreadList threads={visible} rowProps={rowProps} emptyText="空" />
      </SidebarLinkContext.Provider>,
    );
    expect(rowIds()).toEqual(["m", "p", "x"]);
    const masterRow = screen.getByTestId("sidebar-master-row");
    const toggle = within(masterRow).getByRole("button", { name: "展开子对话" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(within(masterRow).getByTestId("link-status-dots")).toBeInTheDocument();

    await userEvent.click(toggle);
    expect(useSidebarMasterExpandStore.getState().records.m).toEqual({ master: true });
    expect(rowIds()).toEqual(["m", "s", "p", "x"]);
    expect(within(masterRow).getByRole("button", { name: "收起子对话" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
  });

  it("从对话报错时默认展开", () => {
    const threads = [thread("m", 1), thread("s", 2)];
    useChatStore.setState({ threads });
    const ctx = contextFor(threads, [group("m", ["s"], { error: "s" })]);
    render(
      <SidebarLinkContext.Provider value={ctx}>
        <SidebarThreadList
          threads={groupThreadsByLink(threads, ctx.groups).visibleThreads}
          rowProps={rowProps}
          emptyText="空"
        />
      </SidebarLinkContext.Provider>,
    );
    const row = screen.getByTestId("sidebar-master-row");
    expect(within(row).getByRole("button", { name: "收起子对话" })).toBeInTheDocument();
    expect(
      within(row).getByTestId("sidebar-slave-row").querySelector("[data-tone]"),
    ).toHaveAttribute("data-tone", "error");
  });

  it("网络图标在行内图标位：收起、展开都用主题色（收起时略淡），行尾有从对话数", async () => {
    renderList([thread("m", 1), thread("s1", 2), thread("s2", 3)], [group("m", ["s1", "s2"])]);
    const row = screen.getByTestId("sidebar-master-row");
    const toggle = within(row).getByTestId("sidebar-master-toggle");
    expect(within(toggle).getByTestId("network-icon")).toBeInTheDocument();
    // 图标与主对话行同在一个定位容器里，而不是挂在行外。
    const item = within(row).getAllByTestId("sidebar-thread-item")[0];
    expect(toggle.parentElement).toBe(item.parentElement);
    expect(toggle.className).toContain(SIDEBAR_LINK_TOGGLE_CLOSED_CLASS);
    expect(toggle).toHaveClass("text-brand", "opacity-70");
    expect(toggle).not.toHaveClass("text-fg-muted");
    expect(within(row).getByTestId("sidebar-slave-count")).toHaveTextContent("2");

    await userEvent.click(toggle);
    expect(toggle.className).toContain(SIDEBAR_LINK_TOGGLE_OPEN_CLASS);
    expect(within(row).queryByTestId("link-status-dots")).toBeNull();
    await userEvent.click(toggle);
    expect(useSidebarMasterExpandStore.getState().records.m).toEqual({ master: false });
    expect(toggle.className).toContain(SIDEBAR_LINK_TOGGLE_CLOSED_CLASS);
    expect(toggle).toHaveClass("text-brand");
  });

  it("从对话缩进一层，状态点画在自己的图标位里", () => {
    useSidebarMasterExpandStore.setState({ records: { m: { master: true } } });
    renderList([thread("m", 1), thread("s", 2)], [group("m", ["s"])]);
    const slaveRow = screen.getByTestId("sidebar-slave-row");
    expect(slaveRow.parentElement?.className).toContain(SIDEBAR_SLAVE_INDENT_CLASS);
    const slot = within(slaveRow).getByTestId("sidebar-thread-icon-slot");
    expect(slot.querySelector("[data-tone]")).toHaveAttribute("data-tone", "idle");
  });

  it("有待确定时行尾显示待确定数，没有时不显示", () => {
    useQuestionStore.setState({
      byMaster: { m: { questions: [], pendingCount: 3, loaded: true } },
    });
    const { unmount } = renderList([thread("m", 1), thread("s", 2)], [group("m", ["s"])]);
    const row = screen.getByTestId("sidebar-master-row");
    expect(within(row).getByTestId("question-pending-button")).toHaveTextContent("3");
    unmount();
    useQuestionStore.setState({
      byMaster: { m: { questions: [], pendingCount: 0, loaded: true } },
    });
    renderList([thread("m", 1), thread("s", 2)], [group("m", ["s"])]);
    expect(screen.queryByTestId("question-pending-button")).toBeNull();
  });

  it("待确定数落在主对话行的高亮框里，悬停出现的 ⋯ 在它左边、不让它挪位（设计稿 11-12 ㉑）", () => {
    useQuestionStore.setState({
      byMaster: { m: { questions: [], pendingCount: 4, loaded: true } },
    });
    renderList([thread("m", 1), thread("s", 2)], [group("m", ["s"])]);
    const row = screen.getByTestId("sidebar-master-row");
    // 高亮框 = 对话行自己那层（悬停、选中的底色都画在它上面）。
    const highlight = within(row).getAllByTestId("sidebar-thread-item")[0];
    const pending = within(row).getByTestId("question-pending-button");
    expect(highlight).toContainElement(pending);
    const tail = within(highlight).getByTestId("sidebar-thread-tail");
    expect(tail).toContainElement(pending);
    const more = within(tail).getByTestId("sidebar-thread-more");
    // ⋯ 在 DOM 顺序上排在待确定数之前，出现时只占标题的空间。
    expect(more.compareDocumentPosition(pending) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(pending.querySelector("[data-unread-badge]")).toHaveClass("bg-badge-warning");
  });

  it("从对话行不显示自己的待确定角标；从对话提的问题记在主对话组里，由主对话行统计", () => {
    useSidebarMasterExpandStore.setState({ records: { m: { master: true } } });
    useQuestionStore.setState({
      byMaster: {
        // 从对话 s 用 question_ask 提的问题：master_thread_id 是 m。
        m: { questions: [], pendingCount: 2, loaded: true },
        // 从对话成为从对话前名下的旧记录：不再单独显示。
        s: { questions: [], pendingCount: 5, loaded: true },
      },
    });
    renderList([thread("m", 1), thread("s", 2)], [group("m", ["s"])]);
    const buttons = screen.getAllByTestId("question-pending-button");
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toHaveTextContent("2");
    const slaveRow = screen.getByTestId("sidebar-slave-row");
    expect(within(slaveRow).queryByTestId("question-pending-button")).toBeNull();
  });

  it("没有 Provider 时按普通列表渲染", () => {
    useChatStore.setState({ threads: [] });
    render(<SidebarThreadList threads={[thread("a", 1)]} rowProps={rowProps} emptyText="空" />);
    expect(screen.queryByTestId("sidebar-master-row")).toBeNull();
    expect(rowIds()).toEqual(["a"]);
  });
});

describe("左栏跨项目主从组", () => {
  it("组名为「协作 · 主对话名」，展开后主对话行带项目标签", async () => {
    const threads = [thread("m", 1), thread("s", 2, { workspaceUuid: "ws-b" })];
    useChatStore.setState({ threads });
    const ctx = contextFor(threads, [group("m", ["s"], { cross: true })]);
    const link = groupThreadsByLink(threads, ctx.groups).crossGroups[0];
    render(
      <SidebarLinkContext.Provider value={ctx}>
        <MasterSlaveGroupRow link={link} rowProps={rowProps} />
      </SidebarLinkContext.Provider>,
    );
    const header = screen.getByRole("button", { name: /协作对话 · 对话m/ });
    expect(header).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(header);
    expect(useSidebarMasterExpandStore.getState().records.m).toEqual({ group: true });
    await userEvent.click(screen.getByRole("button", { name: "展开子对话" }));
    const tags = screen.getAllByTestId("sidebar-link-project").map((el) => el.textContent);
    expect(tags).toContain("项目A");
    expect(tags).toContain("项目B");
  });

  it("分组内主对话的图标在行内，从对话同样缩进一层", () => {
    const threads = [thread("m", 1), thread("s", 2, { workspaceUuid: "ws-b" })];
    useChatStore.setState({ threads });
    useSidebarMasterExpandStore.setState({ records: { m: { group: true, master: true } } });
    const ctx = contextFor(threads, [group("m", ["s"], { cross: true })]);
    const link = groupThreadsByLink(threads, ctx.groups).crossGroups[0];
    render(
      <SidebarLinkContext.Provider value={ctx}>
        <MasterSlaveGroupRow link={link} rowProps={rowProps} />
      </SidebarLinkContext.Provider>,
    );
    const row = screen.getByTestId("sidebar-master-row");
    const toggle = within(row).getByTestId("sidebar-master-toggle");
    expect(toggle.parentElement?.className).toContain("relative");
    expect(toggle.className).toContain("absolute");
    const slaveRow = screen.getByTestId("sidebar-slave-row");
    expect(slaveRow.parentElement?.className).toContain(SIDEBAR_SLAVE_INDENT_CLASS);
    expect(
      within(slaveRow).getByTestId("sidebar-thread-icon-slot").querySelector("[data-tone]"),
    ).not.toBeNull();
  });
});
