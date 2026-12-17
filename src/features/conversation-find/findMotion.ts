import { LOW_GRAPHICS_ATTR } from "../../shared/theme/constants";
import { prefersReducedMotion } from "../../shared/ui/motion/prefersReducedMotion";

/** 该停动效（系统要求减少动态且没选「始终开启」），或开了低图形模式：胶囊不播动画，跳转不做平滑滚动。 */
export function reduceFindMotion(): boolean {
  const reduced = prefersReducedMotion();
  const lowGraphics =
    typeof document !== "undefined" && document.documentElement.hasAttribute(LOW_GRAPHICS_ATTR);
  return reduced || lowGraphics;
}

export function findScrollBehavior(): ScrollBehavior {
  return reduceFindMotion() ? "auto" : "smooth";
}
