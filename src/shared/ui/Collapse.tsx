import { useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { prefersReducedMotion } from "./motion/prefersReducedMotion";

/** 与 `COLLAPSE_CLASS` 的 duration 一致；收起后到期才卸载内容。 */
export const COLLAPSE_DURATION_MS = 220;

const COLLAPSE_CLASS =
  "grid transition-[grid-template-rows,opacity] duration-[220ms] ease-[cubic-bezier(0.2,0,0,1)] reduce-motion:transition-none";

/**
 * 高度自适应的展开 / 收起过渡：`grid-template-rows` 在 0fr ↔ 1fr 之间插值，
 * 不需要测量内容高度。收起时先播完动画再卸载，展开前内容不挂载（长列表不占渲染）。
 */
export function Collapse({
  open,
  children,
  className = "",
}: {
  open: boolean;
  children: ReactNode;
  /** 作用于内层内容容器。 */
  className?: string;
}) {
  const [mounted, setMounted] = useState(open);
  const [shown, setShown] = useState(open);
  useLayoutEffect(() => {
    if (open) {
      setMounted(true);
      return;
    }
    setShown(false);
  }, [open]);

  // 过渡需要先以 0fr 画出一帧才有起点。挪到下一帧切 1fr，而不是在 layout effect 里强制同步
  // 回流：否则刚挂载的整列内容要在点击后、首帧前被排版两遍，长列表展开时会顿一下。
  useEffect(() => {
    if (!open || !mounted || shown) return;
    const frame = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(frame);
  }, [open, mounted, shown]);

  useEffect(() => {
    if (open || !mounted) return;
    if (prefersReducedMotion()) {
      setMounted(false);
      return;
    }
    const timer = setTimeout(() => setMounted(false), COLLAPSE_DURATION_MS);
    return () => clearTimeout(timer);
  }, [open, mounted]);

  if (!mounted) return null;
  return (
    <div
      data-state={shown ? "open" : "closed"}
      aria-hidden={!open}
      inert={!open}
      className={`${COLLAPSE_CLASS} ${shown ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"}`}
    >
      <div className={`min-h-0 overflow-hidden ${className}`}>{children}</div>
    </div>
  );
}
