/**
 * 折纸燕子 ENTRY 变体的播放状态（落地说明 6.3）。
 *
 * - 挂载时是「进入」（run = "enter"），播放中。
 * - 鼠标移入：没在播就把 run 在 "a" / "b" 之间换。两个关键帧内容一样，只是名字不同，
 *   换名字会让同一段重播从头开始；进入之后只会在 a / b 之间换，不会再走一遍进入。
 *   不用 `:hover` 直接挂重播动画：移开时动画名会变回去，多播一遍。
 * - 播放中再移入不重来：最右一列（它最后结束）的 animationend / animationcancel 到了才算播完。
 *   减少动画时动画是 none，没有结束事件，一直算「在播」，移入也什么都不做，直接是蓝色。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { FOLD_LAST_COLUMN } from "./foldSwallowPaths";

/** 当前这一段：进入，或重播 a / b。 */
export type FoldRun = "enter" | "a" | "b";

function isLastColumn(target: EventTarget | null): boolean {
  return (
    target instanceof Element && target.getAttribute("data-column") === String(FOLD_LAST_COLUMN)
  );
}

export function useFoldReplay(enabled: boolean) {
  const [run, setRun] = useState<FoldRun>("enter");
  const playing = useRef(true);
  const hitRef = useRef<HTMLSpanElement>(null);

  const onMouseEnter = useCallback(() => {
    if (playing.current) return;
    playing.current = true;
    setRun((prev) => (prev === "a" ? "b" : "a"));
  }, []);

  useEffect(() => {
    const el = hitRef.current;
    if (!enabled || !el) return;
    const done = (event: Event) => {
      if (isLastColumn(event.target)) playing.current = false;
    };
    // 原生监听：React 没有 onAnimationCancel；被隐藏打断的动画只会发 animationcancel。
    el.addEventListener("animationend", done);
    el.addEventListener("animationcancel", done);
    return () => {
      el.removeEventListener("animationend", done);
      el.removeEventListener("animationcancel", done);
    };
  }, [enabled]);

  return { run, hitRef, onMouseEnter };
}
