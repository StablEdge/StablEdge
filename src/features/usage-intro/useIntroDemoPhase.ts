import { useEffect, useState } from "react";
import { USAGE_INTRO_DEMO_SKELETON_MS } from "./constants";
import { useIntroStore } from "./introStore";

export type IntroDemoPhase = "skeleton" | "filled";

/**
 * 导览 Demo 工作区展示阶段：先骨架屏，再切换为占位预填充内容。
 * `active` 结束或变为 false 时复位为 skeleton，便于下次激活。
 */
export function useIntroDemoPhase(): IntroDemoPhase {
  const active = useIntroStore((s) => s.active);
  const [phase, setPhase] = useState<IntroDemoPhase>("skeleton");

  useEffect(() => {
    if (!active) {
      setPhase("skeleton");
      return undefined;
    }

    setPhase("skeleton");
    const timer = window.setTimeout(() => {
      setPhase("filled");
    }, USAGE_INTRO_DEMO_SKELETON_MS);

    return () => window.clearTimeout(timer);
  }, [active]);

  return phase;
}
