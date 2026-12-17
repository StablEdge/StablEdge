/**
 * 问题导航的悬停预览卡：整个导航只渲染一份，放在 `<nav>` 同级（`position: fixed`，自身 z-index
 * 高于导航），状态留在本组件里，悬停只重渲这张卡，不牵动导航行。
 */
import { useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { computeTipInlineStart, computeTipTop } from "./navPlacement";

/**
 * 锚点只记悬停条目的上下边与导航的行内起始边；卡片的 top / 行内偏移在挂载后按实测尺寸算，
 * 保证不越过窗口边。
 */
export interface NavTipState {
  text: string;
  anchorTop: number;
  anchorBottom: number;
  /** 导航行内起始边距窗口同侧边的距离（LTR 为左缘坐标，RTL 为距右边的距离）。 */
  navStart: number;
  rtl: boolean;
  /** 来源行：首行是「来信 · 名 · 时间」，正文只留前两行。 */
  source: boolean;
}

type TipPosition = { top: number; inlineStart: number };

export interface NavTipHandle {
  show: (tip: NavTipState) => void;
  hide: () => void;
}

export function QuestionNavTip({ handleRef }: { handleRef: React.Ref<NavTipHandle> }) {
  const [tip, setTip] = useState<NavTipState | null>(null);
  const [tipPos, setTipPos] = useState<TipPosition | null>(null);
  const tipRef = useRef<HTMLSpanElement | null>(null);

  useImperativeHandle(handleRef, () => ({ show: setTip, hide: () => setTip(null) }), []);

  // 卡片挂载后才知道实际尺寸：在绘制前算好位置，长预览也不会越过窗口边。
  useLayoutEffect(() => {
    const el = tipRef.current;
    if (!tip || !el) {
      setTipPos(null);
      return;
    }
    const anchor = { top: tip.anchorTop, bottom: tip.anchorBottom };
    setTipPos({
      top: computeTipTop(anchor, el.offsetHeight, { height: window.innerHeight }),
      inlineStart: computeTipInlineStart(tip.navStart, el.offsetWidth, window.innerWidth),
    });
  }, [tip]);

  if (!tip) return null;
  // 行数截断放在内层：外层的内边距不参与 line-clamp，被截掉的下一行不会从内边距里露出半截。
  return (
    <span
      ref={tipRef}
      className="sd-questionNav-tip"
      role="tooltip"
      style={{
        top: tipPos?.top ?? tip.anchorTop,
        [tip.rtl ? "right" : "left"]: tipPos?.inlineStart ?? tip.navStart,
        visibility: tipPos === null ? "hidden" : undefined,
      }}
    >
      <span className={`sd-questionNav-tipText${tip.source ? " is-source" : ""}`}>{tip.text}</span>
    </span>
  );
}
