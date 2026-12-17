/**
 * 左栏主对话行展开 / 收起：行首网络图标与行尾「计数 + chevron」两处开关、持久化，
 * 以及标签组 ∨ 菜单「全部在左栏展开」与左栏的联动（同屏渲染两者，走同一个 store）。
 */
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../../i18n";
import type { Thread } from "../../../../entities/chat/types";
import { PERSIST_KEY } from "../../../../platform/storage";
import { useChatStore } from "../../../../stores/chatStore";
import { SidebarThreadList } from "../../../../components/Layout/workspaceSidebar/SidebarThreadList";
import type { ThreadLinkGroup } from "../threadLinkApi";
import { indexGroups } from "../threadLinkModel";
import { useThreadLinkStore } from "../threadLinkStore";
import { SlaveMenuButton } from "../SlaveMenuButton";
import { SIDEBAR_SLAVE_CHEVRON_OPEN_CLASS } from "../constants";
import { groupThreadsByLink } from "./groupThreadsByLink";
import { SidebarLinkContext } from "./sidebarLinkContext";
import { useSidebarMasterExpandStore } from "./sidebarMasterExpandStore";
import { useQuestionStore } from "../question/questionStore";

vi.mock("../question/useMasterPendingCount", () => ({ useMasterPendingCount: () => 0 }));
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

const THREADS = [thread("m"), thread("s1"), thread("s2"), thread("n")];

function Sidebar() {
  const groups = indexGroups([group("m", ["s1", "s2"])]);
  const view = groupThreadsByLink(THREADS, groups);
  return (
    <SidebarLinkContext.Provider
      value={{ groups, activity: view.activity, projectName: () => undefined }}
    >
      <SidebarThreadList
        threads={view.visibleThreads}
        rowProps={{
          activeThreadId: null,
          onSwitch: vi.fn(),
          onDelete: vi.fn(),
          onRename: vi.fn(),
          onTogglePin: vi.fn(),
        }}
        emptyText="空"
      />
    </SidebarLinkContext.Provider>
  );
}

const slaveTitles = () =>
  screen.queryAllByTestId("sidebar-slave-row").map((row) => row.textContent ?? "");

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  useChatStore.setState({ threads: THREADS });
  useThreadLinkStore.setState({ groups: indexGroups([group("m", ["s1", "s2"])]) });
  useSidebarMasterExpandStore.setState({ records: {} });
  useQuestionStore.setState({ byMaster: {} });
});

describe("左栏主对话行展开 / 收起", () => {
  it("行尾「计数 + chevron」可展开、再点收起；子行出现 / 消失，chevron 跟着转", async () => {
    render(<Sidebar />);
    const toggle = screen.getByTestId("sidebar-master-count-toggle");
    const chevron = within(toggle).getByTestId("sidebar-master-chevron");
    expect(slaveTitles()).toEqual([]);
    expect(chevron).not.toHaveClass(SIDEBAR_SLAVE_CHEVRON_OPEN_CLASS);
    expect(chevron).toHaveClass("reduce-motion:transition-none");

    await userEvent.click(toggle);
    expect(slaveTitles()).toEqual(["对话s1", "对话s2"]);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(chevron).toHaveClass(SIDEBAR_SLAVE_CHEVRON_OPEN_CLASS);
    expect(screen.getByTestId("sidebar-master-toggle")).toHaveAttribute("aria-expanded", "true");

    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(useSidebarMasterExpandStore.getState().records.m).toEqual({ master: false });
  });

  it("行首网络图标与行尾展开钮是同一个开关，tooltip 走 i18n", async () => {
    render(<Sidebar />);
    const icon = screen.getByTestId("sidebar-master-toggle");
    expect(icon).toHaveAttribute("title", "展开子对话");
    await userEvent.click(icon);
    expect(slaveTitles()).toHaveLength(2);
    expect(icon).toHaveAttribute("title", "收起子对话");
    expect(screen.getByTestId("sidebar-master-count-toggle")).toHaveAttribute(
      "aria-expanded",
      "true",
    );
  });

  it("点展开钮不会切换到主对话", async () => {
    const onSwitch = vi.fn();
    const groups = indexGroups([group("m", ["s1", "s2"])]);
    render(
      <SidebarLinkContext.Provider value={{ groups, activity: {}, projectName: () => undefined }}>
        <SidebarThreadList
          threads={groupThreadsByLink(THREADS, groups).visibleThreads}
          rowProps={{
            activeThreadId: null,
            onSwitch,
            onDelete: vi.fn(),
            onRename: vi.fn(),
            onTogglePin: vi.fn(),
          }}
          emptyText="空"
        />
      </SidebarLinkContext.Provider>,
    );
    await userEvent.click(screen.getByTestId("sidebar-master-count-toggle"));
    expect(onSwitch).not.toHaveBeenCalled();
  });

  it("展开状态写进持久化存储", async () => {
    render(<Sidebar />);
    await userEvent.click(screen.getByTestId("sidebar-master-count-toggle"));
    const raw = localStorage.getItem(PERSIST_KEY.SIDEBAR_MASTER_EXPAND_V1);
    expect(raw).not.toBeNull();
    expect(JSON.parse(raw ?? "{}").state.records.m).toEqual({ master: true });
  });
});

describe("标签组 ∨ 菜单「全部在左栏展开」联动左栏", () => {
  it("点菜单项后左栏这组主对话展开、从对话子行出现", async () => {
    const user = userEvent.setup();
    render(
      <>
        <SlaveMenuButton
          masterId="m"
          ownerId="g"
          activeSlaveId={null}
          expanded={false}
          onOpenSlave={vi.fn()}
        />
        <Sidebar />
      </>,
    );
    expect(slaveTitles()).toEqual([]);
    await user.click(screen.getByTestId("capsule-slave-menu"));
    await user.click(screen.getByTestId("slave-menu-expand-sidebar"));
    expect(slaveTitles()).toEqual(["对话s1", "对话s2"]);
    expect(screen.getByTestId("sidebar-master-count-toggle")).toHaveAttribute(
      "aria-expanded",
      "true",
    );
  });
});
