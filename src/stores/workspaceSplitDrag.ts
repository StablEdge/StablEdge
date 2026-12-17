/**
 * 拖动分隔条时的「只动相邻两块」换算（无 React / IO 依赖，可单测）。
 *
 * 布局树只存比例，且横排三栏是嵌套的二叉树（如 `file | (editor | conversation)`）。
 * 拖外层分隔条只改外层比例的话，内层分支整体变宽变窄，它的比例不变，于是离分隔条
 * 较远的那一栏也跟着按比例伸缩——这就是「拖左侧分隔条三栏一起缩放」的根因。
 *
 * 这里在改外层比例的同时，沿分隔条两侧「贴着分隔条的那条边」往下找同方向的嵌套分支，
 * 把它们里**不贴分隔条**的那一侧固定成拖拽前的像素，反算出新比例。这样只有紧挨分隔条
 * 的两块在变，其余各块像素不动；贴边一块到最小尺寸就截住，不会去挤别的块。
 */
import { clampRatioToMinSizes, measureMinSize, type PaneMinSize } from "./workspaceLayoutMetrics";
import {
  WORKSPACE_SPLIT_DIRECTION,
  clampWorkspaceRatio,
  type WorkspaceLeafId,
  type WorkspaceRenderBranch,
  type WorkspaceRenderNode,
  type WorkspaceSplitDirection,
} from "./workspaceLayoutTree";

/** 某个分支（按存储树路径）的新比例。 */
export interface SplitRatioUpdate {
  path: readonly number[];
  ratio: number;
}

export interface SplitDragContext {
  /** 单块最小宽高；不可见（含正在滑出）的块传 0。 */
  minSizeOf: (leafId: WorkspaceLeafId) => PaneMinSize;
  /** 该块是否参与排版；整侧不可见的子树会被同级铺满。 */
  isVisible: (leafId: WorkspaceLeafId) => boolean;
}

export interface SplitDragPlan {
  /** 被拖分支自己的新比例（已按最小尺寸夹取）。 */
  ratio: number;
  /** 为保持非相邻块像素不变而需要同步改写的嵌套分支比例。 */
  updates: SplitRatioUpdate[];
}

interface ChainLink {
  path: readonly number[];
  /** 这一层里不贴分隔条的那一侧，拖拽期间保持的像素。 */
  pinnedPx: number;
}

interface EdgeChain {
  links: ChainLink[];
  pinnedPx: number;
  /** 最终贴着分隔条的那一块（子树）沿拖拽方向的最小尺寸。 */
  adjacentMinPx: number;
}

function axisMin(
  node: WorkspaceRenderNode,
  direction: WorkspaceSplitDirection,
  ctx: SplitDragContext,
): number {
  const min = measureMinSize(node, ctx.minSizeOf);
  return direction === WORKSPACE_SPLIT_DIRECTION.ROW ? min.width : min.height;
}

function hasVisibleLeaf(node: WorkspaceRenderNode, ctx: SplitDragContext): boolean {
  if (node.type === "leaf") return ctx.isVisible(node.leafId);
  return hasVisibleLeaf(node.children[0], ctx) || hasVisibleLeaf(node.children[1], ctx);
}

/**
 * 沿分隔条一侧的贴边路径收集同方向嵌套分支。
 *
 * `edgeAtEnd` = true 表示分隔条在这棵子树的末端（右 / 下），贴边的是第二个孩子，固定
 * 第一个孩子；反之固定第二个孩子。各层的当前像素按渲染时的同一套夹取规则复算。
 */
function collectEdgeChain(
  start: WorkspaceRenderNode,
  startPx: number,
  edgeAtEnd: boolean,
  direction: WorkspaceSplitDirection,
  ctx: SplitDragContext,
): EdgeChain {
  const links: ChainLink[] = [];
  let node = start;
  let size = startPx;
  let pinnedTotal = 0;
  while (node.type === "split" && node.direction === direction) {
    const [first, second] = node.children;
    const firstShown = hasVisibleLeaf(first, ctx);
    const secondShown = hasVisibleLeaf(second, ctx);
    if (!firstShown || !secondShown) {
      // 只剩一侧在排版：它铺满整块，没有可固定的一侧。
      node = firstShown ? first : second;
      continue;
    }
    const ratio = clampRatioToMinSizes(
      node.ratio,
      size,
      axisMin(first, direction, ctx),
      axisMin(second, direction, ctx),
    );
    const firstPx = ratio * size;
    const pinnedPx = edgeAtEnd ? firstPx : size - firstPx;
    links.push({ path: node.path, pinnedPx });
    pinnedTotal += pinnedPx;
    size -= pinnedPx;
    node = edgeAtEnd ? second : first;
  }
  return { links, pinnedPx: pinnedTotal, adjacentMinPx: axisMin(node, direction, ctx) };
}

/**
 * 一侧的有效下限：固定像素 + 贴边块的最小尺寸。
 *
 * 不低于原有的整侧最小尺寸；当前已经比有效下限还小（窗口被压窄过）时，以当前尺寸为
 * 下限——只许变大、不许再缩，免得为了缩它反过来去挤固定的块。
 */
function sideMinPx(regularMinPx: number, currentPx: number, chain: EdgeChain): number {
  return Math.max(regularMinPx, Math.min(currentPx, chain.pinnedPx + chain.adjacentMinPx));
}

/** 按新的整侧像素逐层反算比例：固定一侧像素不变，差额全落在贴边块上。 */
function redistribute(chain: EdgeChain, sidePx: number, edgeAtEnd: boolean): SplitRatioUpdate[] {
  const updates: SplitRatioUpdate[] = [];
  let size = sidePx;
  for (const link of chain.links) {
    if (size <= 0) break;
    const firstPx = edgeAtEnd ? link.pinnedPx : size - link.pinnedPx;
    updates.push({ path: link.path, ratio: firstPx / size });
    size -= link.pinnedPx;
  }
  return updates;
}

/**
 * 由光标给出的原始比例算出被拖分支的新比例，以及需要同步改写的嵌套分支比例。
 *
 * 两侧都没有同方向嵌套（例如 `editor | conversation`）时 `updates` 为空，结果与单纯
 * 按两侧最小尺寸夹取完全一致。
 */
export function planSplitDrag(
  node: WorkspaceRenderBranch,
  totalPx: number,
  rawRatio: number,
  ctx: SplitDragContext,
): SplitDragPlan {
  const { direction } = node;
  const [first, second] = node.children;
  const firstMin = axisMin(first, direction, ctx);
  const secondMin = axisMin(second, direction, ctx);
  if (totalPx <= 0) {
    return { ratio: clampRatioToMinSizes(rawRatio, totalPx, firstMin, secondMin), updates: [] };
  }
  const startRatio = clampRatioToMinSizes(node.ratio, totalPx, firstMin, secondMin);
  // 容器连两侧原有最小尺寸都装不下：沿用原规则（对半溢出），不做像素固定。
  if (firstMin + secondMin > totalPx) return { ratio: startRatio, updates: [] };
  const firstStartPx = startRatio * totalPx;
  const secondStartPx = totalPx - firstStartPx;
  const leading = collectEdgeChain(first, firstStartPx, true, direction, ctx);
  const trailing = collectEdgeChain(second, secondStartPx, false, direction, ctx);
  const lo = sideMinPx(firstMin, firstStartPx, leading) / totalPx;
  const hi = 1 - sideMinPx(secondMin, secondStartPx, trailing) / totalPx;
  // 两侧都已顶在有效下限上时 lo 与 hi 只差浮点误差，原地不动。
  const ratio = lo > hi ? startRatio : Math.min(hi, Math.max(lo, clampWorkspaceRatio(rawRatio)));
  const firstPx = ratio * totalPx;
  return {
    ratio,
    updates: [
      ...redistribute(leading, firstPx, true),
      ...redistribute(trailing, totalPx - firstPx, false),
    ],
  };
}
