import { useEffect, useState } from "react";
import {
  FIND_CAPSULE_ENTER_CLASS,
  FIND_CAPSULE_ENTER_MS,
  FIND_CAPSULE_EXIT_CLASS,
  FIND_CAPSULE_EXIT_MS,
} from "./constants";
import { reduceFindMotion } from "./findMotion";

export interface FindCapsuleMotion {
  /** 是否挂载（退出动画播放期间仍挂载）。 */
  rendered: boolean;
  /** 当前要加的动画类；减少动态 / 低图形模式下恒为空。 */
  motionClass: string;
}

/**
 * 胶囊的进入 / 退出：打开时挂载并加进入类，关闭时换退出类、播完再卸载。
 * 只用 transform / opacity（见 conversationFind.css），不改布局尺寸。
 */
export function useFindCapsuleMotion(open: boolean): FindCapsuleMotion {
  const [rendered, setRendered] = useState(open);
  const [motionClass, setMotionClass] = useState("");

  useEffect(() => {
    const reduced = reduceFindMotion();
    if (open) {
      setRendered(true);
      if (reduced) {
        setMotionClass("");
        return;
      }
      setMotionClass(FIND_CAPSULE_ENTER_CLASS);
      const timer = window.setTimeout(() => setMotionClass(""), FIND_CAPSULE_ENTER_MS);
      return () => window.clearTimeout(timer);
    }
    if (reduced) {
      setMotionClass("");
      setRendered(false);
      return;
    }
    setMotionClass(FIND_CAPSULE_EXIT_CLASS);
    const timer = window.setTimeout(() => {
      setMotionClass("");
      setRendered(false);
    }, FIND_CAPSULE_EXIT_MS);
    return () => window.clearTimeout(timer);
  }, [open]);

  return { rendered: rendered || open, motionClass };
}
