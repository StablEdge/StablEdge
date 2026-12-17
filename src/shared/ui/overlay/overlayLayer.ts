/**
 * 弹层叠放顺序（浮层里再打开的确认框 / 下拉菜单都 portal 到 body，DOM 上不在父浮层里面）。
 *
 * 每个打开着的层（OverlayShell 面板、ModalRoot 遮罩）在根节点上带 `data-overlay-layer=<序号>`，
 * 序号按打开先后单调递增。浮层据此过滤「轻关闭」：
 * - Esc 只关最上层；
 * - 点击 / 焦点落在比自己后打开的层里（从自己里面打开的确认框、下拉）不算「外部」。
 * 真正落在所有层之外的点击照常关闭。
 */
import { useState } from "react";

/** 层根节点上的标记属性；值是打开顺序号。 */
export const OVERLAY_LAYER_ATTR = "data-overlay-layer";
const LAYER_SELECTOR = `[${OVERLAY_LAYER_ATTR}]`;
/** 未打开的层不带序号。 */
export const OVERLAY_LAYER_NONE = 0;

let lastLayerSeq = OVERLAY_LAYER_NONE;

/** 新打开一层时取序号。 */
export function nextOverlayLayerSeq(): number {
  lastLayerSeq += 1;
  return lastLayerSeq;
}

function seqOf(element: Element): number {
  const value = Number(element.getAttribute(OVERLAY_LAYER_ATTR));
  return Number.isFinite(value) ? value : OVERLAY_LAYER_NONE;
}

/** 目标是否落在比 `seq` 后打开的层里（层可以嵌套，逐级往外找）。 */
export function isInsideHigherLayer(target: EventTarget | null | undefined, seq: number): boolean {
  if (!(target instanceof Element)) return false;
  let layer = target.closest(LAYER_SELECTOR);
  while (layer) {
    if (seqOf(layer) > seq) return true;
    layer = layer.parentElement?.closest(LAYER_SELECTOR) ?? null;
  }
  return false;
}

function openLayerSeqs(): number[] {
  return Array.from(document.querySelectorAll(LAYER_SELECTOR), seqOf);
}

/** `seq` 是否是当前打开着的最上层。 */
export function isTopOverlayLayer(seq: number): boolean {
  return openLayerSeqs().every((other) => other <= seq);
}

/** 打开期间的层序号；关闭时为 `OVERLAY_LAYER_NONE`，每次重新打开取新序号（排到最上面）。 */
export function useOverlayLayerSeq(open: boolean): number {
  const [layer, setLayer] = useState(() => ({
    open,
    seq: open ? nextOverlayLayerSeq() : OVERLAY_LAYER_NONE,
  }));
  if (layer.open !== open) {
    const next = { open, seq: open ? nextOverlayLayerSeq() : OVERLAY_LAYER_NONE };
    setLayer(next);
    return next.seq;
  }
  return layer.seq;
}

/** 层根节点要展开的属性；未打开时不带标记。 */
export function overlayLayerProps(seq: number): Partial<Record<typeof OVERLAY_LAYER_ATTR, number>> {
  return seq === OVERLAY_LAYER_NONE ? {} : { [OVERLAY_LAYER_ATTR]: seq };
}
