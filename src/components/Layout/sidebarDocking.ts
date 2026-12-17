/**
 * 左侧栏「停靠 / 悬浮」的判定（无 React 依赖，可单测）。
 *
 * 三栏是按比例分配空间的，渲染层不认最小尺寸：容器一旦窄于布局的推导下限，对话区就会
 * 被压到 `CONVERSATION_MIN_WIDTH` 以下。窗口能放大时靠系统最小尺寸兜住，但最大化、
 * 窄屏、启动瞬间这些场景下放大这条路走不通，只能让布局自己让出空间。
 *
 * 侧栏就是那个让位的人：展开态停靠在流里占 224px，宽度不够时自动收起、在流里只留
 * 56px 的图标条，三栏因此拿回 168px；完整内容仅在悬停图标栏时以浮层临时展示。
 */
export const SIDEBAR_DOCK = {
  /** 展开态停靠在布局流里，挤占三栏的宽度。 */
  EXPANDED: "expanded",
  /** 只在流里留一条图标栏；展开内容（如果要显示）走悬浮层。 */
  RAIL: "rail",
} as const;

export type SidebarDock = (typeof SIDEBAR_DOCK)[keyof typeof SIDEBAR_DOCK];

export interface SidebarPresentation {
  dock: SidebarDock;
  /**
   * 悬浮层是否常驻。窄屏只改变实际呈现、不覆盖用户在宽屏下的展开意图，
   * 因此当前策略始终为 false；保留该字段让呈现层与悬浮 store 的协议保持显式。
   */
  floatingPinned: boolean;
}

export interface SidebarPresentationInput {
  /** 用户在标题栏点出来的意图：想不想看到展开的侧栏。 */
  sidebarOpen: boolean;
  /**
   * 当前窗口宽度是否还放得下停靠的展开侧栏。
   *
   * 收的是判定结果而不是宽度本身：调用方据此只在越过阈值的那一刻更新状态，缩放窗口的
   * 过程中不会每帧把侧栏子树（会话列表可能上百条）重渲一遍。
   */
  canDockExpanded: boolean;
}

/**
 * 按可用宽度决定侧栏该停靠还是悬浮。
 *
 * 宽度不足时只保留图标栏，悬浮内容由指针进入图标栏临时唤起；不会再把原先的
 * 展开意图映射为常驻悬浮层，否则悬停抽屉就失去了意义。
 */
export function resolveSidebarPresentation({
  sidebarOpen,
  canDockExpanded,
}: SidebarPresentationInput): SidebarPresentation {
  if (!sidebarOpen) return { dock: SIDEBAR_DOCK.RAIL, floatingPinned: false };
  return canDockExpanded
    ? { dock: SIDEBAR_DOCK.EXPANDED, floatingPinned: false }
    : { dock: SIDEBAR_DOCK.RAIL, floatingPinned: false };
}
