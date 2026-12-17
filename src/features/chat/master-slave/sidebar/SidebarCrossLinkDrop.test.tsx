/**
 * 左栏跨项目拖拽 = 设为协作对话（用户 11-21 选方案 A）的整条链路：
 * 项目抽屉（ProjectFolderTree）里的对话行拖到跨项目主从组的标题行 / 组内对话行上，
 * 走真实的 contextReferenceDrag，松手调用 `useThreadLinkStore.link(source, master)`；
 * 同项目根层互拖仍弹窗建组，拖到别的项目的分组仍不可放。
 */
import { fireEvent, render } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../../i18n";
import type { Thread } from "../../../../entities/chat/types";
import { useChatStore } from "../../../../stores/chatStore";
import { ProjectFolderTree } from "../../../../components/Layout/workspaceSidebar/ProjectFolderTree";
import { DRAG_THRESHOLD_PX } from "../../../../platform/localFileDrag";
import { DROP_ACTIVE_ATTR } from "../../../../platform/contextReferenceDrag";
import type { ThreadLinkGroup } from "../threadLinkApi";
import { indexGroups } from "../threadLinkModel";
import { useThreadLinkStore } from "../threadLinkStore";
import {
  SIDEBAR_DROP_KIND,
  SIDEBAR_DROP_KIND_ATTR,
  folderDropZoneProps,
} from "../../sidebarFolders/sidebarDropTarget";
import { groupThreadsByLink } from "./groupThreadsByLink";
import { SidebarLinkContext } from "./sidebarLinkContext";
import { MasterSlaveGroupRow } from "./MasterSlaveGroupRow";
import { useSidebarMasterExpandStore } from "./sidebarMasterExpandStore";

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

const WS_A = "ws-a";
const WS_B = "ws-b";
const START = 10;
const PAST_THRESHOLD = START + DRAG_THRESHOLD_PX * 4;

function thread(id: string, workspaceUuid: string): Thread {
  return { id, title: `对话${id}`, createdAt: 0, updatedAt: 1, workspaceUuid };
}

/** 跨项目组：主对话 m 在 ws-b，从对话 s 在 ws-a。 */
const CROSS_GROUP: ThreadLinkGroup = {
  master_thread_id: "m",
  master_workspace_uuid: WS_B,
  cross_workspace: true,
  slaves: [
    {
      thread_id: "s",
      workspace_uuid: WS_A,
      sort_order: 0,
      created_at_ms: 0,
      cross_workspace: true,
      report_state: null,
      report_seq: 0,
      report_at_ms: null,
    },
  ],
};

const THREADS = [thread("x", WS_A), thread("y", WS_A), thread("m", WS_B), thread("s", WS_A)];

const rowProps = {
  activeThreadId: null,
  onSwitch: vi.fn(),
  onDelete: vi.fn(),
  onRename: vi.fn(),
  onTogglePin: vi.fn(),
};

function renderSidebar() {
  const groups = indexGroups([CROSS_GROUP]);
  const view = groupThreadsByLink(THREADS, groups);
  const handlers = {
    onMoveThread: vi.fn(),
    onDropThreadOnThread: vi.fn(),
    onCreateFolderWith: vi.fn(),
  };
  render(
    <SidebarLinkContext.Provider
      value={{ groups, activity: view.activity, projectName: (uuid) => uuid ?? undefined }}
    >
      <ProjectFolderTree
        workspaceUuid={WS_A}
        threads={view.visibleThreads.filter((item) => item.workspaceUuid === WS_A)}
        folders={[]}
        folderIdByThread={{}}
        expandedFolders={{}}
        onToggleFolder={vi.fn()}
        onEditFolder={vi.fn()}
        onTogglePinFolder={vi.fn()}
        onDeleteFolder={vi.fn()}
        {...handlers}
        rowProps={rowProps}
      />
      <MasterSlaveGroupRow link={view.crossGroups[0]} rowProps={rowProps} />
    </SidebarLinkContext.Provider>,
  );
  return handlers;
}

function rowOf(threadId: string): HTMLElement {
  const row = document.querySelector<HTMLElement>(
    `[data-testid='sidebar-thread-item'][data-thread-id='${threadId}']`,
  );
  if (!row) throw new Error(`no row for ${threadId}`);
  return row;
}

function linkHeader(): HTMLElement {
  const header = document.querySelector<HTMLElement>(
    `[${SIDEBAR_DROP_KIND_ATTR}='${SIDEBAR_DROP_KIND.link}']`,
  );
  if (!header) throw new Error("no link group header");
  return header;
}

function pointer(type: string, x: number, y: number) {
  window.dispatchEvent(new MouseEvent(type, { clientX: x, clientY: y }));
}

/** 从 `threadId` 行拖到 `target` 上：返回松手前落点是否高亮。 */
function dragOnto(threadId: string, target: Element): boolean {
  document.elementFromPoint = vi.fn(() => target);
  const button = rowOf(threadId).querySelector("button");
  if (!button) throw new Error(`no title button for ${threadId}`);
  fireEvent.pointerDown(button, { button: 0, clientX: START, clientY: START });
  pointer("pointermove", PAST_THRESHOLD, PAST_THRESHOLD);
  const highlighted = document.querySelector(`[${DROP_ACTIVE_ATTR}='true']`) !== null;
  pointer("pointerup", PAST_THRESHOLD, PAST_THRESHOLD);
  return highlighted;
}

const link = vi.fn(() => Promise.resolve(true));
const originalElementFromPoint = document.elementFromPoint;

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  link.mockClear();
  useChatStore.setState({ threads: THREADS });
  useThreadLinkStore.setState({ groups: indexGroups([CROSS_GROUP]), link });
  useSidebarMasterExpandStore.setState({ records: { m: { group: true, master: true } } });
});

afterEach(() => {
  document.elementFromPoint = originalElementFromPoint;
});

describe("左栏跨项目拖拽设为协作对话", () => {
  it("A 项目的对话拖到跨项目主从组标题行：高亮，松手 link(source, master)", () => {
    const handlers = renderSidebar();
    const header = linkHeader();
    expect(dragOnto("x", header.querySelector("span") ?? header)).toBe(true);
    expect(link).toHaveBeenCalledWith("x", "m");
    expect(handlers.onDropThreadOnThread).not.toHaveBeenCalled();
    expect(handlers.onMoveThread).not.toHaveBeenCalled();
  });

  it("拖到跨项目组里的对话行上：从对话换算到它的主对话", () => {
    renderSidebar();
    expect(dragOnto("x", rowOf("s"))).toBe(true);
    expect(link).toHaveBeenCalledWith("x", "m");
    link.mockClear();
    dragOnto("y", rowOf("m"));
    expect(link).toHaveBeenCalledWith("y", "m");
  });

  it("组内成员拖到自己组的标题行：canLink 不通过，不可放", () => {
    renderSidebar();
    expect(dragOnto("s", linkHeader())).toBe(false);
    expect(link).not.toHaveBeenCalled();
  });

  it("回归：同项目根层拖到根层仍弹窗建组，不设为协作对话", () => {
    const handlers = renderSidebar();
    dragOnto("x", rowOf("y"));
    expect(handlers.onDropThreadOnThread).toHaveBeenCalledWith("x", "y");
    expect(link).not.toHaveBeenCalled();
  });

  it("拖到别的项目的分组上仍不可放", () => {
    const handlers = renderSidebar();
    const zone = document.createElement("div");
    for (const [key, value] of Object.entries(folderDropZoneProps(WS_B, "fb"))) {
      zone.setAttribute(key, value);
    }
    document.body.appendChild(zone);
    expect(dragOnto("x", zone)).toBe(false);
    expect(handlers.onMoveThread).not.toHaveBeenCalled();
    expect(link).not.toHaveBeenCalled();
    zone.remove();
  });
});
