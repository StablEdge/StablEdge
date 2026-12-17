/**
 * 左栏主对话行的版式回归：高亮框与普通行同一套 class（左右边缘对齐），
 * 从对话数在对话行框内、但不在标题的截断容器里（不会被裁掉）。
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../../i18n";
import type { Thread } from "../../../../entities/chat/types";
import { useChatStore } from "../../../../stores/chatStore";
import { SidebarThreadList } from "../../../../components/Layout/workspaceSidebar/SidebarThreadList";
import type { ThreadLinkGroup } from "../threadLinkApi";
import { indexGroups } from "../threadLinkModel";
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

function thread(id: string): Thread {
  return { id, title: `对话${id}`, createdAt: 0, updatedAt: 1, workspaceUuid: "ws-a" };
}

function group(master: string, slaves: string[]): ThreadLinkGroup {
  return {
    master_thread_id: master,
    master_workspace_uuid: "ws-a",
    cross_workspace: false,
    slaves: slaves.map((id, index) => ({
      thread_id: id,
      workspace_uuid: "ws-a",
      sort_order: index,
      created_at_ms: 0,
      cross_workspace: false,
      report_state: null,
      report_seq: 0,
      report_at_ms: null,
    })),
  };
}

function renderList(activeThreadId: string | null) {
  const threads = [thread("m"), thread("s"), thread("n"), thread("k")];
  useChatStore.setState({ threads });
  const groups = indexGroups([group("m", ["s"])]);
  const view = groupThreadsByLink(threads, groups);
  render(
    <SidebarLinkContext.Provider
      value={{ groups, activity: view.activity, projectName: () => undefined }}
    >
      <SidebarThreadList
        threads={view.visibleThreads}
        rowProps={{
          activeThreadId,
          onSwitch: vi.fn(),
          onDelete: vi.fn(),
          onRename: vi.fn(),
          onTogglePin: vi.fn(),
        }}
        emptyText="空"
      />
    </SidebarLinkContext.Provider>,
  );
}

function item(threadId: string): HTMLElement {
  const el = document.querySelector(
    `[data-testid='sidebar-thread-item'][data-thread-id='${threadId}']`,
  );
  if (!(el instanceof HTMLElement)) throw new Error(`no row ${threadId}`);
  return el;
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  useSidebarMasterExpandStore.setState({ records: {} });
  useQuestionStore.setState({ byMaster: {} });
});

describe("左栏主对话行与普通行对齐", () => {
  it("选中时主对话行与普通行的高亮框 class 完全一致", () => {
    renderList("m");
    const masterActive = item("m").className;
    expect(masterActive).toContain("bg-surface-active");
    cleanup();
    renderList("n");
    expect(item("n").className).toBe(masterActive);
  });

  it("未选中时也一致，且主对话行外层没有多出的行外元素", () => {
    renderList(null);
    expect(item("m").className).toBe(item("n").className);
    const wrapper = item("m").parentElement;
    // 同级只剩叠在图标位上的展开钮，计数与待答数都在对话行框内。
    const siblings = Array.from(wrapper?.children ?? []).filter((el) => el !== item("m"));
    expect(siblings.map((el) => el.getAttribute("data-testid"))).toEqual(["sidebar-master-toggle"]);
  });
});

describe("左栏从对话数徽标", () => {
  it("在对话行框内的行尾槽位里，不在任何截断容器中", () => {
    renderList(null);
    const row = screen.getByTestId("sidebar-master-row");
    const count = within(row).getByTestId("sidebar-slave-count");
    expect(count).toHaveTextContent("1");
    expect(count).toHaveClass("shrink-0");
    expect(count.closest("[data-testid='sidebar-thread-action-slot']")).not.toBeNull();
    expect(count.closest("[data-testid='sidebar-thread-item']")).toBe(item("m"));
    expect(count.closest(".truncate")).toBeNull();
    // 标题按钮（flex-1 + 截断）里不能有它；它只在自己的展开钮里。
    expect(count.closest("button")).toHaveAttribute("data-testid", "sidebar-master-count-toggle");
  });
});
