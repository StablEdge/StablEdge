/**
 * 对话工作区的几何常量与窗口尺寸推导（无 React 依赖，可单测）。
 *
 * 各块的相对大小由布局树的比例决定（见 `stores/workspaceLayoutTree`），本模块只负责
 * 两件与像素有关的事：每类工作区能用起来的最小宽高，以及由当前布局反推出的主窗口
 * 最小尺寸。
 */
import { CONVERSATION_MIN_WIDTH, PANEL_MIN_WIDTH } from "./project-files/constants";
import { EDITOR_MIN_WIDTH } from "../../components/editor/constants";
import {
  WORKSPACE_PANE_KIND,
  isResidentPaneKind,
  leafKindOf,
  type WorkspaceLeafId,
  type WorkspacePaneKind,
  type WorkspaceResidentPaneKind,
} from "../../stores/workspaceLayoutTree";
import {
  measureMinSize,
  type PaneMinSize,
  type WorkspaceMeasurableNode,
} from "../../stores/workspaceLayoutMetrics";

export const REM_PX = 16;
export const SIDEBAR_EXPANDED_WIDTH = 280;
export const SIDEBAR_COLLAPSED_WIDTH = 56;

/**
 * 布局树父容器右侧留白（px，Tailwind `pr-2` = 0.5rem）。
 *
 * 这是工作区容器边界留白，不属于任何一块内容。
 */
export const CHAT_WORKSPACE_RIGHT_PAD_PX = 0.5 * REM_PX;

/**
 * 对话工作区最小尺寸的安全余量（px，宽高同用）。
 *
 * 各块最小尺寸 + 侧栏 + 容器留白是「恰好铺满」的精确和，零余量时窗口拉到下限会因
 * 滚动条 / 边框 / 取整造成裁切。这里额外预留一段缓冲。
 */
export const CHAT_WORKSPACE_MIN_SIZE_BUFFER = 24;

/**
 * 各类工作区能用起来的最小宽高（px）。
 *
 * 竖排之后高度也成了会被拖动的维度，所以每类都要给出高度下限：对话区要同时放下消息
 * 流与输入框，所以最高；文件树可以只露几行；编辑器要留住标签条 + 工具条 + 状态条。
 */
export const CHAT_PANE_MIN_SIZE: Record<WorkspacePaneKind, PaneMinSize> = {
  [WORKSPACE_PANE_KIND.FILE]: { width: PANEL_MIN_WIDTH, height: 180 },
  [WORKSPACE_PANE_KIND.CONVERSATION]: { width: CONVERSATION_MIN_WIDTH, height: 320 },
  [WORKSPACE_PANE_KIND.EDITOR]: { width: EDITOR_MIN_WIDTH, height: 220 },
  [WORKSPACE_PANE_KIND.TERMINAL]: { width: 240, height: 180 },
  // 插件 UI 是一块 iframe，宿主无从得知它需要多大；给一个「能看出内容」的下限，
  // 将来由 manifest 自报。
  [WORKSPACE_PANE_KIND.PLUGIN]: { width: 240, height: 200 },
};

/** 单个叶子的最小宽高；无法识别的叶子按编辑器算（最宽松的一档）。 */
export function chatPaneMinSize(leafId: WorkspaceLeafId): PaneMinSize {
  return CHAT_PANE_MIN_SIZE[leafKindOf(leafId) ?? WORKSPACE_PANE_KIND.EDITOR];
}

/** 三类常驻工作区在容器中的实际可见性（隐藏一律按不可见处理）。 */
export type PaneVisibility = Record<WorkspaceResidentPaneKind, boolean>;

/**
 * 生成「这个叶子该不该渲染」的判定。
 *
 * 只有一个来源：所属常驻工作区被用户隐藏。插件叶子没有显隐开关——关掉就是从树上摘
 * 掉——所以只要还在树上就一定渲染。
 */
export function visibleLeafFilter(hidden: PaneVisibility): (leafId: WorkspaceLeafId) => boolean {
  return (leafId) => {
    const kind = leafKindOf(leafId);
    if (!isResidentPaneKind(kind)) return kind === WORKSPACE_PANE_KIND.PLUGIN;
    return !hidden[kind];
  };
}

/**
 * 由当前渲染树反推主窗口需要的最小内容尺寸。
 *
 * 横排时各块最小宽相加、竖排时相加的是高度，所以同样几块内容在不同排布下对窗口的
 * 要求完全不同——这也是为什么这里必须吃布局树，而不能按固定三栏求和。
 * `expandedWidth` 是展开侧栏的实际宽度（用户主题可改），默认 280。
 */
export function chatWorkspaceMinSize(
  sidebarOpen: boolean,
  root: WorkspaceMeasurableNode | null,
  expandedWidth: number = SIDEBAR_EXPANDED_WIDTH,
): PaneMinSize {
  const sidebarWidth = sidebarOpen ? expandedWidth : SIDEBAR_COLLAPSED_WIDTH;
  const content = root ? measureMinSize(root, chatPaneMinSize) : { width: 0, height: 0 };
  return {
    width: Math.ceil(
      sidebarWidth + content.width + CHAT_WORKSPACE_RIGHT_PAD_PX + CHAT_WORKSPACE_MIN_SIZE_BUFFER,
    ),
    height: Math.ceil(content.height + CHAT_WORKSPACE_MIN_SIZE_BUFFER),
  };
}
