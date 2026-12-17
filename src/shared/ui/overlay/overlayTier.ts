/**
 * 弹层叠放档位（z 轴）。浮层、弹窗都 portal 到 body，DOM 上谁也不在谁里面，层级只能按
 * 「从哪里打开」决定：在浮层里打开的弹窗必须盖住这个浮层（遮罩把它一起虚化），
 * 这类弹窗里再开的下拉又得盖住弹窗。
 *
 * 档位沿 React 组件树往下传（portal 不切断 context）：
 * - BASE：主界面。弹窗 `z-modal`，浮层 `POPOVER_Z_INDEX`。
 * - RAISED：浮层内部。弹窗 `MODAL_ABOVE_POPOVER_LAYER_CLASS`，浮层 `POPOVER_RAISED_Z_INDEX`。
 * 只有两档：浮层套浮层再开弹窗这类三层以上的叠放不在支持范围内。
 *
 * 自由浮窗（`FloatingWindowShell`）是页面上的常驻窗口：BASE 档排在弹窗与浮层下面，
 * 从它里面打开的下拉、弹窗沿用 BASE 档就能盖住它。
 */
import { createContext, useContext } from "react";
import {
  MODAL_ABOVE_POPOVER_LAYER_CLASS,
  MODAL_LAYER_CLASS,
  POPOVER_RAISED_Z_INDEX,
  POPOVER_Z_INDEX,
} from "../modalConstants";
import { FLOATING_WINDOW_Z_INDEX } from "./constants";

export const OVERLAY_TIER = {
  BASE: "base",
  RAISED: "raised",
} as const;

export type OverlayTier = (typeof OVERLAY_TIER)[keyof typeof OVERLAY_TIER];

/** 当前所处的档位；OverlayShell 给它里面的内容提供 RAISED。 */
export const OverlayTierContext = createContext<OverlayTier>(OVERLAY_TIER.BASE);

export function useOverlayTier(): OverlayTier {
  return useContext(OverlayTierContext);
}

/** 本档位下弹窗遮罩的层级 class。 */
export function modalLayerClassForTier(tier: OverlayTier): string {
  return tier === OVERLAY_TIER.RAISED ? MODAL_ABOVE_POPOVER_LAYER_CLASS : MODAL_LAYER_CLASS;
}

/** 本档位下浮层面板的 z-index。 */
export function popoverZIndexForTier(tier: OverlayTier): number {
  return tier === OVERLAY_TIER.RAISED ? POPOVER_RAISED_Z_INDEX : POPOVER_Z_INDEX;
}

/**
 * 本档位下自由浮窗的 z-index。主界面里低于弹窗和浮层；在浮层内部（RAISED）打开时
 * 至少要盖住那个浮层，排到 RAISED 浮层同档。
 */
export function floatingWindowZIndexForTier(tier: OverlayTier): number {
  return tier === OVERLAY_TIER.RAISED ? POPOVER_RAISED_Z_INDEX : FLOATING_WINDOW_Z_INDEX;
}
