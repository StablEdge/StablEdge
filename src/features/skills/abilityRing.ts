import { useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";

/**
 * 新装能力那圈彩虹光的进出场编排（光圈本体见 `index.css` 的 `.sd-ability-new`）。
 *
 * 淡出必须由卡片自己收尾，不能交给高亮 store 的计时器：那个计时器从"安装成功"起算，
 * 而卡片要等重扫能力、刷新列表、跳回已装载之后才挂上来，两者差着几百毫秒到几秒。如果
 * 让 store 到点直接摘掉高亮，卡片这边就是一下子消失——用户看到的正是这个突兀。所以这里
 * 只认"高亮由真变假"这个时刻，从那一刻起再留 `ABILITY_RING_FADE_MS` 给光圈淡出。
 */
export const ABILITY_RING_FADE_MS = 900;

/** 淡出时长同时喂给 CSS，避免过渡时长与这里的计时器各写一份而对不上。 */
const FADE_STYLE = {
  "--sd-ability-new-fade": `${ABILITY_RING_FADE_MS}ms`,
} as CSSProperties;

export interface AbilityRingPresentation {
  /** 拼进卡片 className；不高亮也不在淡出时为空串。 */
  className: string;
  style?: CSSProperties;
}

export function useAbilityRing(highlighted: boolean | undefined): AbilityRingPresentation {
  const [leaving, setLeaving] = useState(false);
  // 只有"亮过"的卡片才需要淡出；初次渲染就不高亮的卡片不能凭 false 触发一次离场。
  const wasHighlighted = useRef(false);

  useEffect(() => {
    if (highlighted) {
      wasHighlighted.current = true;
      setLeaving(false);
      return;
    }
    if (!wasHighlighted.current) return;
    wasHighlighted.current = false;
    setLeaving(true);
    const timer = setTimeout(() => setLeaving(false), ABILITY_RING_FADE_MS);
    return () => clearTimeout(timer);
  }, [highlighted]);

  if (!highlighted && !leaving) return { className: "" };
  return {
    className: leaving ? " sd-ability-new sd-ability-new-leaving" : " sd-ability-new",
    style: FADE_STYLE,
  };
}
