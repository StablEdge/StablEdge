import { useEffect, useState } from "react";

/** Ant Design X `Think` 折叠动画的兜底时长（其 CSSMotion 的 motionDeadline）。 */
export const THINK_COLLAPSE_HOLD_MS = 500;

/**
 * 折叠内容按需挂载：展开时挂上，收起后再保留 `holdMs` 让收起动画有内容可收，之后卸载。
 *
 * `Think` 收起时只把内容藏起来、不卸载；流式思考 / 探索在折叠状态下仍会逐帧解析
 * Markdown，长对话里这是主要的渲染压力。
 */
export function useLazyMount(open: boolean, holdMs: number = THINK_COLLAPSE_HOLD_MS): boolean {
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) setMounted(true);

  useEffect(() => {
    if (open || !mounted) return;
    const timer = setTimeout(() => setMounted(false), holdMs);
    return () => clearTimeout(timer);
  }, [open, mounted, holdMs]);

  return open || mounted;
}
