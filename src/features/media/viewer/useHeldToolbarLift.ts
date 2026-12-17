/**
 * 指针停在工具栏行上时冻结工具栏的上移量（0088）。
 *
 * 工具栏跟随图片下缘（`mediaToolbarLiftPx`）：每次缩放、旋转都会改变上移量。
 * 如果按钮在点击后立刻挪走，光标下就换成了工具栏内边距、百分比文字或遮罩留白，
 * 接着的点击要么没反应，要么误关查看器，表现为「缩小偶尔点不动，多点几下又好了」。
 * 所以指针在工具栏行上时保持按下前的位置，指针离开后再贴回图片下缘。
 */
import { useState } from "react";

export interface HeldToolbarLift {
  /** 实际生效的上移量（像素）。 */
  lift: number;
  /** 挂到工具栏行上。 */
  handlers: {
    onPointerEnter: () => void;
    onPointerLeave: () => void;
  };
}

export function useHeldToolbarLift(lift: number): HeldToolbarLift {
  const [held, setHeld] = useState<number | null>(null);
  return {
    lift: held ?? lift,
    handlers: {
      onPointerEnter: () => setHeld((current) => current ?? lift),
      onPointerLeave: () => setHeld(null),
    },
  };
}
