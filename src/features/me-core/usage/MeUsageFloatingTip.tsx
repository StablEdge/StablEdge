import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { useOverlayBrowserAvoidance } from "../../../shared/ui/overlay/browserAvoidance";
import { OverlayPortal } from "../../../shared/ui/overlay/OverlayPortal";
import { popoverZIndexForTier, useOverlayTier } from "../../../shared/ui/overlay/overlayTier";
import type { MeUsageDay } from "./meUsageDays";
import { placeUsageTip, type UsageTipBox, type UsageTipPlacement } from "./meUsageTipPlacement";
import { MeUsageTipBody } from "./MeUsageTipBody";

/**
 * 悬停提示挂到 body（fixed），不会被侧栏或弹层的 overflow 裁掉。
 * 先隐藏着量一次自身尺寸，再按视口算位置：放不下就翻面，靠边就往里收。
 * 层级取浮层档（在弹层里打开时也盖得住弹层）。提示可能伸出侧栏盖到浏览器视图，按重叠避让：
 * 没盖到就不动浏览器，悬停频繁开关也不会闪。
 *
 * 用回调 ref 记下节点：portal 的挂载点要晚一帧才建好，节点出现时要再算一次位置，
 * 否则刚挂上的提示会一直停在隐藏状态。
 */
export function MeUsageFloatingTip({
  day,
  anchor,
  placement,
  fallbackCurrency,
}: {
  day: MeUsageDay;
  anchor: UsageTipBox;
  placement: UsageTipPlacement;
  fallbackCurrency: string;
}) {
  const [node, setNode] = useState<HTMLDivElement | null>(null);
  const nodeRef = useRef<HTMLDivElement | null>(null);
  const attach = useCallback((element: HTMLDivElement | null) => {
    nodeRef.current = element;
    setNode(element);
  }, []);
  useOverlayBrowserAvoidance(true, { overlayRef: nodeRef });
  const tier = useOverlayTier();
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    if (!node) return;
    setPos(
      placeUsageTip(anchor, { width: node.offsetWidth, height: node.offsetHeight }, placement, {
        width: window.innerWidth,
        height: window.innerHeight,
      }),
    );
  }, [node, anchor, placement, day]);

  return (
    <OverlayPortal>
      <div
        ref={attach}
        className="pointer-events-none fixed left-0 top-0"
        style={{
          zIndex: popoverZIndexForTier(tier),
          transform: pos ? `translate(${pos.left}px, ${pos.top}px)` : undefined,
          visibility: pos ? "visible" : "hidden",
        }}
      >
        <MeUsageTipBody day={day} fallbackCurrency={fallbackCurrency} />
      </div>
    </OverlayPortal>
  );
}
