/**
 * 编辑页画布与真实工作区之间的尺寸换算（纯函数，可单测）。
 *
 * 画布是真实工作区的缩小版：编辑页盖在工作区上，扣掉顶栏、底栏和内边距后剩下的就是
 * 画布。各块的最小宽高（`CHAT_PANE_MIN_SIZE`）是按真实像素定的，所以画布上夹取比例、
 * 判断能否放下时，都先把画布尺寸乘回真实尺寸再比，看到的约束与应用之后完全一致。
 */
import { CONVERSATION_MIN_WIDTH } from "../project-files/constants";
import { chatPaneMinSize } from "../chatPaneLayout";
import { clampRatioToMinSizes, measureMinSize } from "../../../stores/workspaceLayoutMetrics";
import {
  WORKSPACE_SPLIT_DIRECTION,
  type WorkspaceRenderBranch,
  type WorkspaceRenderNode,
} from "../../../stores/workspaceLayoutTree";

export interface BoardSize {
  width: number;
  height: number;
}

/** 画布 1px 相当于真实工作区多少 px。 */
export interface BoardScale {
  x: number;
  y: number;
}

export const IDENTITY_SCALE: BoardScale = { x: 1, y: 1 };

export function boardScale(frame: BoardSize, canvas: BoardSize): BoardScale {
  if (canvas.width <= 0 || canvas.height <= 0 || frame.width <= 0 || frame.height <= 0) {
    return IDENTITY_SCALE;
  }
  return { x: frame.width / canvas.width, y: frame.height / canvas.height };
}

export function minSizeOf(node: WorkspaceRenderNode): BoardSize {
  return measureMinSize(node, chatPaneMinSize);
}

/**
 * 把一个原始比例夹到两侧都不小于最小尺寸。
 *
 * `spanPx` 是画布上该分支沿分割方向、扣掉分隔条后的长度。
 */
export function clampBranchRatio(
  node: WorkspaceRenderBranch,
  ratio: number,
  spanPx: number,
  scale: BoardScale,
): number {
  const isRow = node.direction === WORKSPACE_SPLIT_DIRECTION.ROW;
  const first = minSizeOf(node.children[0]);
  const second = minSizeOf(node.children[1]);
  return clampRatioToMinSizes(
    ratio,
    spanPx * (isRow ? scale.x : scale.y),
    isRow ? first.width : first.height,
    isRow ? second.width : second.height,
  );
}

export interface BranchGeometry {
  ratio: number;
  first: BoardSize;
  second: BoardSize;
}

/** 分支按夹取后的比例分给两侧的画布尺寸，自上而下逐层传递。 */
export function resolveBranchGeometry(
  node: WorkspaceRenderBranch,
  size: BoardSize,
  scale: BoardScale,
  splitterPx: number,
): BranchGeometry {
  const isRow = node.direction === WORKSPACE_SPLIT_DIRECTION.ROW;
  const span = Math.max(0, (isRow ? size.width : size.height) - splitterPx);
  const ratio = clampBranchRatio(node, node.ratio, span, scale);
  const firstSpan = span * ratio;
  const secondSpan = span - firstSpan;
  return isRow
    ? {
        ratio,
        first: { width: firstSpan, height: size.height },
        second: { width: secondSpan, height: size.height },
      }
    : {
        ratio,
        first: { width: size.width, height: firstSpan },
        second: { width: size.width, height: secondSpan },
      };
}

/**
 * 换成 `next` 之后是否会比现在更放不下。
 *
 * 只拦「变得更挤且超出工作区」的落点：当前布局本来就超出时（窗口很小又选了四栏预设），
 * 不至于连往回挪都被拦住。
 */
export function dropWouldOverflow(
  current: WorkspaceRenderNode | null,
  next: WorkspaceRenderNode | null,
  frame: BoardSize,
): boolean {
  if (!next || frame.width <= 0 || frame.height <= 0) return false;
  const after = minSizeOf(next);
  const before = current ? minSizeOf(current) : { width: 0, height: 0 };
  return (
    (after.width > frame.width && after.width > before.width) ||
    (after.height > frame.height && after.height > before.height)
  );
}

/**
 * 临时编辑器按比例挤占对话区后，对话剩下的真实宽度是否低于最小宽度。
 *
 * 低于时临时编辑器改为浮在对话之上，而不是把对话挤到不可用。宽度未知（尚未测量）时
 * 按能挤处理。
 */
export function peekMustOverlay(
  conversationWidthPx: number,
  scaleX: number,
  ratio: number,
): boolean {
  if (conversationWidthPx <= 0) return false;
  return conversationWidthPx * scaleX * (1 - ratio) < CONVERSATION_MIN_WIDTH;
}
