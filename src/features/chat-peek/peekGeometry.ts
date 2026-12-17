/**
 * 临时编辑器落在哪（纯函数，可单测）：贴着对话区的左侧或右侧（用户设置），宽度为对话区
 * 的一定比例，只与对话区分成两块，其它面板不动。
 *
 * 对话剩下的宽度低于最小宽度时不再挤压，改为浮在对话之上。坐标都相对工作区外框。
 */
import { PEEK_DOCK_SIDE, type PeekDockSettings } from "./peekDockPrefs";

export interface PeekRectLike {
  left: number;
  top: number;
  width: number;
  height: number;
}

export const PEEK_SIDE = {
  LEFT: "left",
  RIGHT: "right",
  TOP: "top",
  BOTTOM: "bottom",
} as const;

export type PeekSide = (typeof PEEK_SIDE)[keyof typeof PEEK_SIDE];

export interface PeekRegion extends PeekRectLike {
  /** 预览窗从哪一侧滑入。 */
  side: PeekSide;
}

export interface PeekDock {
  region: PeekRegion;
  /** 浮在对话之上（对话不让位）。 */
  overlay: boolean;
  /** 对话区要在临时编辑器那一侧让出的宽度（px）；浮层时为 0。 */
  reserve: number;
}

/**
 * 按设置算出临时编辑器的位置。
 *
 * 没有对话区（被隐藏）时没有可挤占的对象，按同样比例浮在整个工作区的对应一侧。
 */
export function dockPeek(
  frame: PeekRectLike,
  conversation: PeekRectLike | null,
  settings: PeekDockSettings,
  conversationMinWidth: number,
  splitterPx: number,
): PeekDock {
  const isRight = settings.side === PEEK_DOCK_SIDE.RIGHT;
  const side = isRight ? PEEK_SIDE.RIGHT : PEEK_SIDE.LEFT;
  if (!conversation || conversation.width <= 0 || conversation.height <= 0) {
    const width = Math.round(frame.width * settings.ratio);
    return {
      region: {
        side,
        left: isRight ? frame.width - width : 0,
        top: 0,
        width,
        height: frame.height,
      },
      overlay: true,
      reserve: 0,
    };
  }
  const convLeft = conversation.left - frame.left;
  const convTop = conversation.top - frame.top;
  const width = Math.round(conversation.width * settings.ratio);
  const overlay = conversation.width - width - splitterPx < conversationMinWidth;
  return {
    region: {
      side,
      left: isRight ? convLeft + conversation.width - width : convLeft,
      top: convTop,
      width,
      height: conversation.height,
    },
    overlay,
    reserve: overlay ? 0 : width + splitterPx,
  };
}

/**
 * 临时编辑器与对话之间分界线的 x（相对工作区外框）：停在右侧是它的左边缘，停在左侧是
 * 右边缘；停靠和浮层一样。分隔条热区从这里向右伸（`SPLITTER_PLACEMENT.AFTER`），
 * 停在左侧时就落在临时编辑器外面，不盖住它贴边的滚动条。
 */
export function peekSplitterBoundaryX(
  region: Pick<PeekRectLike, "left" | "width">,
  settings: Pick<PeekDockSettings, "side">,
): number {
  return settings.side === PEEK_DOCK_SIDE.RIGHT ? region.left : region.left + region.width;
}

/** 指针位置 → 临时编辑器占对话区的比例（未夹取）。 */
export function peekRatioAt(
  clientX: number,
  conversation: Pick<PeekRectLike, "left" | "width">,
  settings: Pick<PeekDockSettings, "side">,
): number {
  if (conversation.width <= 0) return 0;
  const fromSide =
    settings.side === PEEK_DOCK_SIDE.RIGHT
      ? conversation.left + conversation.width - clientX
      : clientX - conversation.left;
  return fromSide / conversation.width;
}

/** 入场动画的起始位移：沿滑入方向退回一小段。 */
export function peekEnterOffset(side: PeekSide, distance: number): string {
  switch (side) {
    case PEEK_SIDE.LEFT:
      return `translate3d(${-distance}px, 0, 0)`;
    case PEEK_SIDE.RIGHT:
      return `translate3d(${distance}px, 0, 0)`;
    case PEEK_SIDE.TOP:
      return `translate3d(0, ${-distance}px, 0)`;
    case PEEK_SIDE.BOTTOM:
      return `translate3d(0, ${distance}px, 0)`;
  }
}
