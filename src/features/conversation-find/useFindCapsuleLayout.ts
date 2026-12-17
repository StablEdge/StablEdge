/**
 * 胶囊在标签栏里的摆放：绝对定位，贴在右侧操作区左边，从右侧空白处划出。
 *
 * - 右侧空白够：宽 FIND_CAPSULE_WIDTH_PX，标签不被挡。
 * - 空白不够：仍是这个宽度，盖住标签栏右段（标签栏本身可横向滚动，被盖住的标签滚出来即可）。
 * - 操作区左边连 FIND_CAPSULE_COMPACT_BELOW_PX 都放不下（窗口很窄 / 多栏分屏）：
 *   紧凑形态，盖住整条标签栏（含右侧按钮），计数与上一个 / 下一个改成更紧凑的排布。
 * 无论哪种都不占布局，打开关闭不改变对话区高度。
 */
import { useLayoutEffect, useState, type CSSProperties, type RefObject } from "react";
import { WORKSPACE_HEADER_ACTIONS_ATTR } from "../../shared/ui/WorkspaceHeader";
import {
  FIND_CAPSULE_COMPACT_BELOW_PX,
  FIND_CAPSULE_EDGE_GAP_PX,
  FIND_CAPSULE_WIDTH_PX,
} from "./constants";

export interface FindCapsuleLayout {
  compact: boolean;
  style: CSSProperties;
}

const COMPACT_LAYOUT: FindCapsuleLayout = {
  compact: true,
  style: { left: FIND_CAPSULE_EDGE_GAP_PX, right: FIND_CAPSULE_EDGE_GAP_PX },
};

export function measureFindCapsule(
  rootRect: Pick<DOMRect, "left" | "right">,
  actionsLeft: number | null,
): FindCapsuleLayout {
  const edge = actionsLeft ?? rootRect.right;
  const available = edge - rootRect.left - FIND_CAPSULE_EDGE_GAP_PX * 2;
  if (available < FIND_CAPSULE_COMPACT_BELOW_PX) return COMPACT_LAYOUT;
  return {
    compact: false,
    style: {
      right: rootRect.right - edge + FIND_CAPSULE_EDGE_GAP_PX,
      width: Math.min(FIND_CAPSULE_WIDTH_PX, available),
    },
  };
}

export function useFindCapsuleLayout(
  rootRef: RefObject<HTMLElement | null>,
  active: boolean,
): FindCapsuleLayout {
  const [layout, setLayout] = useState<FindCapsuleLayout>(COMPACT_LAYOUT);

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!active || !root) return;
    // 锚点是与标签栏并列的覆盖层，操作区要到共同的父节点里找。
    const actions = (root.parentElement ?? root).querySelector<HTMLElement>(
      `[${WORKSPACE_HEADER_ACTIONS_ATTR}]`,
    );
    const update = () => {
      const next = measureFindCapsule(
        root.getBoundingClientRect(),
        actions ? actions.getBoundingClientRect().left : null,
      );
      setLayout((current) =>
        current.compact === next.compact &&
        current.style.right === next.style.right &&
        current.style.width === next.style.width
          ? current
          : next,
      );
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(root);
    if (actions) observer.observe(actions);
    return () => observer.disconnect();
  }, [active, rootRef]);

  return layout;
}
