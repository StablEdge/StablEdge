/**
 * 侧栏对话拖拽的落点规则（项目抽屉内）。
 *
 * - 分组标题：移进该分组（已在组内则不可放）。
 * - 项目标题：移回项目根层（本来就在根层则不可放）。
 * - 另一条对话：对方在分组里 → 移进对方的分组；对方也在根层 → 弹窗新建分组。
 * - 别的项目的对话 / 跨项目主从组标题：单条拖拽且 `canLinkTo` 通过时「设为协作对话」
 *   （`linkThread`，用户 11-21 选方案 A）；多选不可放。
 * - 别的项目的分组 / 项目标题仍不可放，避免跨项目串组。
 * - 多选拖拽（`sourceThreadIds`）：整批一起移动；落在根层对话上时整批连同对方一起弹窗建组；
 *   落在选区自己的行上不可放；整批都已在目标分组里时不可放。
 *
 * 落点元素靠 data 属性标记，`contextReferenceDrag` 只负责高亮与松手回调。
 */
import type { DragDropCandidate } from "../../../platform/contextReferenceDrag";
import { SIDEBAR_DRAG_KIND } from "../../workspace-order/constants";
import { isOtherSidebarDragActive } from "../../workspace-order/sidebarDragSession";

export const SIDEBAR_DROP_KIND_ATTR = "data-sidebar-drop";
export const SIDEBAR_DROP_WORKSPACE_ATTR = "data-workspace-uuid";
export const SIDEBAR_DROP_FOLDER_ATTR = "data-folder-id";
export const SIDEBAR_DROP_MASTER_ATTR = "data-master-id";

export const SIDEBAR_DROP_KIND = {
  folder: "folder",
  root: "root",
  link: "link",
} as const;

/** 项目标题上的「移回根层」落点属性。 */
export function rootDropZoneProps(workspaceUuid: string): Record<string, string> {
  return {
    [SIDEBAR_DROP_KIND_ATTR]: SIDEBAR_DROP_KIND.root,
    [SIDEBAR_DROP_WORKSPACE_ATTR]: workspaceUuid,
  };
}

/** 分组标题上的「移进本组」落点属性。 */
export function folderDropZoneProps(
  workspaceUuid: string,
  folderId: string,
): Record<string, string> {
  return {
    [SIDEBAR_DROP_KIND_ATTR]: SIDEBAR_DROP_KIND.folder,
    [SIDEBAR_DROP_FOLDER_ATTR]: folderId,
    [SIDEBAR_DROP_WORKSPACE_ATTR]: workspaceUuid,
  };
}

/** 跨项目主从组标题上的「设为该主对话的协作对话」落点属性。 */
export function linkDropZoneProps(masterId: string): Record<string, string> {
  return {
    [SIDEBAR_DROP_KIND_ATTR]: SIDEBAR_DROP_KIND.link,
    [SIDEBAR_DROP_MASTER_ATTR]: masterId,
  };
}

/**
 * 对话行拖拽时的落点解析：`threadIds` 是多选拖拽时的整批对话（含 `threadId`），单条拖拽不传。
 */
export type SidebarThreadDropResolver = (
  threadId: string,
  x: number,
  y: number,
  threadIds?: readonly string[],
) => DragDropCandidate | null;

const THREAD_ROW_SELECTOR = '[data-testid="sidebar-thread-item"]';
const DROP_ZONE_SELECTOR = `[${SIDEBAR_DROP_KIND_ATTR}]`;

export interface SidebarDropContext {
  workspaceUuid: string;
  sourceThreadId: string;
  /** 是否本项目下的对话；落在别的抽屉的对话上不处理。 */
  isProjectThread: (threadId: string) => boolean;
  /** 对话当前所在分组；根层为 `null`。 */
  folderIdOf: (threadId: string) => string | null;
  moveThread: (threadId: string, folderId: string | null) => void;
  createFolderWith: (sourceThreadId: string, targetThreadId: string) => void;
  /** 多选拖拽时整批的对话（含 `sourceThreadId`）；单条拖拽不传。 */
  sourceThreadIds?: readonly string[];
  /** 多选拖拽落在根层对话上：整批连同对方一起弹窗建组；不传则此处不可放。 */
  createFolderWithMany?: (threadIds: string[]) => void;
  /** 跨项目落点：把 source 设为 target（从对话则换算到其主对话）的协作对话；不传则不可放。 */
  linkThread?: (sourceThreadId: string, targetThreadId: string) => void;
  /** 跨项目落点的合法性预判（层级、上限、自身等）；不传则不可放。 */
  canLinkTo?: (sourceThreadId: string, targetThreadId: string) => boolean;
}

function sourcesOf(ctx: SidebarDropContext): readonly string[] {
  return ctx.sourceThreadIds && ctx.sourceThreadIds.length > 1
    ? ctx.sourceThreadIds
    : [ctx.sourceThreadId];
}

function moveCandidate(
  element: HTMLElement,
  ctx: SidebarDropContext,
  folderId: string | null,
): DragDropCandidate | null {
  const sources = sourcesOf(ctx);
  if (sources.every((id) => ctx.folderIdOf(id) === folderId)) return null;
  return {
    element,
    drop: () => {
      for (const id of sources) ctx.moveThread(id, folderId);
    },
  };
}

/** 跨项目落点：只收单条拖拽，`canLinkTo` 通过才给落点，松手 `linkThread`。 */
function linkCandidate(
  element: HTMLElement,
  ctx: SidebarDropContext,
  targetId: string,
): DragDropCandidate | null {
  const { linkThread, canLinkTo } = ctx;
  if (!linkThread || !canLinkTo || sourcesOf(ctx).length > 1) return null;
  if (!canLinkTo(ctx.sourceThreadId, targetId)) return null;
  return { element, drop: () => linkThread(ctx.sourceThreadId, targetId) };
}

function threadCandidate(row: HTMLElement, ctx: SidebarDropContext): DragDropCandidate | null {
  const targetId = row.dataset.threadId;
  const sources = sourcesOf(ctx);
  if (!targetId || sources.includes(targetId)) return null;
  if (!ctx.isProjectThread(targetId)) return linkCandidate(row, ctx, targetId);
  const targetFolder = ctx.folderIdOf(targetId);
  if (targetFolder !== null) return moveCandidate(row, ctx, targetFolder);
  if (sources.length === 1) {
    return { element: row, drop: () => ctx.createFolderWith(ctx.sourceThreadId, targetId) };
  }
  const createMany = ctx.createFolderWithMany;
  if (!createMany) return null;
  return { element: row, drop: () => createMany([...sources, targetId]) };
}

function zoneCandidate(zone: HTMLElement, ctx: SidebarDropContext): DragDropCandidate | null {
  const kind = zone.getAttribute(SIDEBAR_DROP_KIND_ATTR);
  // 主从组标题不属于任何项目，不按项目过滤；合法性交给 canLinkTo。
  if (kind === SIDEBAR_DROP_KIND.link) {
    const masterId = zone.getAttribute(SIDEBAR_DROP_MASTER_ATTR);
    return masterId ? linkCandidate(zone, ctx, masterId) : null;
  }
  if (zone.getAttribute(SIDEBAR_DROP_WORKSPACE_ATTR) !== ctx.workspaceUuid) return null;
  if (kind === SIDEBAR_DROP_KIND.root) return moveCandidate(zone, ctx, null);
  if (kind === SIDEBAR_DROP_KIND.folder) {
    const folderId = zone.getAttribute(SIDEBAR_DROP_FOLDER_ATTR);
    return folderId ? moveCandidate(zone, ctx, folderId) : null;
  }
  return null;
}

/** 解析光标下的侧栏落点；不可放时返回 `null`。 */
export function resolveSidebarDrop(
  x: number,
  y: number,
  ctx: SidebarDropContext,
): DragDropCandidate | null {
  // 项目排序在途时项目标题不当「移回根层」落点，避免两套高亮叠在一起。
  if (isOtherSidebarDragActive(SIDEBAR_DRAG_KIND.thread)) return null;
  const hit = document.elementFromPoint(x, y);
  if (!hit) return null;
  const row = hit.closest<HTMLElement>(THREAD_ROW_SELECTOR);
  if (row) return threadCandidate(row, ctx);
  const zone = hit.closest<HTMLElement>(DROP_ZONE_SELECTOR);
  return zone ? zoneCandidate(zone, ctx) : null;
}
