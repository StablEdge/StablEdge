/**
 * 专注栏的进出场：切到专注档时从下往上展开滑入，切走时向下收起滑出，收完才卸载。
 * 首次渲染就处于打开状态时直接显示，不播动画。
 *
 * 上方间距由这里的 `pt-2` 提供（父级 space-y 的外边距被清掉），收起时间距跟着收掉。
 */
import { useEffect, useState, type ReactNode } from "react";

export function FocusBarSlot({ open, children }: { open: boolean; children: ReactNode }) {
  const [mounted, setMounted] = useState(open);
  const [shown, setShown] = useState(open);

  useEffect(() => {
    if (!open) {
      setShown(false);
      return;
    }
    setMounted(true);
    const frame = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(frame);
  }, [open]);

  if (!mounted) return null;
  return (
    <div
      className={`!mt-0 grid transition-[grid-template-rows,opacity,transform] duration-300 ease-out reduce-motion:transition-none ${
        shown
          ? "grid-rows-[1fr] translate-y-0 opacity-100"
          : "grid-rows-[0fr] translate-y-2 opacity-0"
      }`}
      onTransitionEnd={(e) => {
        if (e.target === e.currentTarget && !open) setMounted(false);
      }}
    >
      <div className="min-h-0 overflow-hidden">
        <div className="pt-2">{children}</div>
      </div>
    </div>
  );
}
