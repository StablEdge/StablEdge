/**
 * 滚动条上的命中刻度：贴着滚动区右边的一条细轨，按命中在全文里的纵向位置画短横线，当前命中更粗。
 * 只是指示，不接鼠标（滚动条照常能拖）。同一像素上的多个命中只画一条。
 */
import { useEffect, useState, type RefObject } from "react";
import type { DocxFindController } from "./useDocxFind";

const TRACK_CLASS = "pointer-events-none absolute right-0 top-0 z-20 w-2.5";
const TICK_HEIGHT_PX = 2;
const CURRENT_TICK_HEIGHT_PX = 4;
const TICK_STYLE = { backgroundColor: "var(--wna-primary)", opacity: 0.75 } as const;
const CURRENT_TICK_STYLE = { backgroundColor: "var(--find-current-bg)" } as const;

function useClientHeight(ref: RefObject<HTMLElement | null>, active: boolean): number {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    const element = ref.current;
    if (!active || !element) return;
    const update = () => setHeight(element.clientHeight);
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, active]);
  return height;
}

export function DocxFindTicks({
  find,
  scrollRootRef,
}: {
  find: DocxFindController;
  scrollRootRef: RefObject<HTMLElement | null>;
}) {
  const active = find.open && find.scan.matches.length > 0;
  const height = useClientHeight(scrollRootRef, active);
  const { contentHeight, matches } = find.scan;
  if (!active || height === 0 || contentHeight === 0) return null;
  const seen = new Set<number>();
  const ticks: number[] = [];
  for (const match of matches) {
    const top = Math.round((match.y / contentHeight) * height);
    if (seen.has(top)) continue;
    seen.add(top);
    ticks.push(top);
  }
  const currentTop =
    find.current === null ? null : Math.round((find.current.y / contentHeight) * height);
  return (
    <div
      data-testid="docx-find-ticks"
      aria-hidden="true"
      className={TRACK_CLASS}
      style={{ height }}
    >
      {ticks.map((top) => (
        <span
          key={top}
          className="absolute inset-x-0.5 rounded-full"
          style={{ ...TICK_STYLE, top, height: TICK_HEIGHT_PX }}
        />
      ))}
      {currentTop === null ? null : (
        <span
          className="absolute inset-x-0 rounded-full"
          style={{
            ...CURRENT_TICK_STYLE,
            top: currentTop - 1,
            height: CURRENT_TICK_HEIGHT_PX,
          }}
        />
      )}
    </div>
  );
}
