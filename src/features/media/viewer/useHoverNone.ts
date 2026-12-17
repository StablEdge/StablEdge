/** 当前设备没有悬停能力（触屏等）：查看器的左右箭头据此直接以加强态显示。 */
import { useEffect, useState } from "react";
import { MEDIA_HOVER_NONE_QUERY } from "./mediaViewerConstants";

function query(): MediaQueryList | null {
  return typeof window.matchMedia === "function" ? window.matchMedia(MEDIA_HOVER_NONE_QUERY) : null;
}

export function useHoverNone(): boolean {
  const [hoverNone, setHoverNone] = useState(() => query()?.matches ?? false);
  useEffect(() => {
    const list = query();
    if (!list) return;
    const update = () => setHoverNone(list.matches);
    update();
    list.addEventListener?.("change", update);
    return () => list.removeEventListener?.("change", update);
  }, []);
  return hoverNone;
}
